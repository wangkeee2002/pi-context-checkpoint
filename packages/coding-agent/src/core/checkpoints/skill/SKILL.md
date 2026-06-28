---
name: checkpoint-workflow
description: At the start of every real user request, decide whether the user is rejecting earlier completed work and may need a turn checkpoint restore. Also use local checkpoints during exploratory, risky, or multi-stage coding work.
---

# Checkpoint Workflow

Pi has two checkpoint lifetimes:

- **Turn checkpoints** are created automatically after each successfully completed agent run. They preserve stable states across real user messages.
- **Local checkpoints** are created explicitly with `create_checkpoint`. They preserve decision boundaries only within the current user request.

Only one lifetime is restorable at a time.

## Start of every real user request

Before making a modifying tool call, judge whether the new message continues the current work or rejects, retracts, or redefines earlier completed work.

Signals that cross-turn restoration may be appropriate include:

- the user says the previous work was unnecessary, wrong, or should be undone;
- the user asks to return to an earlier design or state;
- the new requirement invalidates one or more completed turns rather than merely extending them.

When such a signal exists, call `list_checkpoints` before modifying the workspace. It returns `mode: "turn"` and the eligible completed-turn checkpoints. Restore the appropriate checkpoint only when discarding those completed turns matches the user's intent.

Do not call `list_checkpoints` mechanically for an ordinary continuation. Once you call a modifying tool, the cross-turn restore window closes for that user request. Read-only inspection may be used first when it is needed to make the decision.

After a turn checkpoint restore, Pi preserves the current user request, summarizes useful lessons from the abandoned branch, and continues from the restored session and Git state. Local checkpoints from the abandoned turns are not available.

## Create a local checkpoint

Within the current user request, call `create_checkpoint` when any condition holds:

- You are about to perform a speculative, risky, or hard-to-reverse set of edits.
- You completed a meaningful stage whose results remain useful even if the next stage fails.
- You are about to choose among materially different implementation approaches.

A common boundary is: inspect and analyze the code, establish the cause or design, create a checkpoint, then implement. If implementation is wrong, restoration retains the analysis while discarding the failed code path.

Write `note` as a compact description of what is already established at this point: verified facts, completed work, current workspace state, and important constraints. Do not use it mainly for the future plan.

Call `create_checkpoint` by itself in an assistant response. Continue the work after its tool result.

Do not create a checkpoint:

- after every file read, small edit, or routine command;
- before any useful state or knowledge has been established;
- merely because a step finished when the next step is routine and low risk;
- as a substitute for committing finished work requested by the user.

## Inspect local checkpoints

After the cross-turn window closes, `list_checkpoints` returns `mode: "local"` and only restorable ancestors created during the current real user request. Call it when considering whether to abandon the current approach, or when you need the exact checkpoint ID.

Always call it immediately before `restore_checkpoint`; do not rely on a remembered ID.

## Restore a checkpoint

Call `restore_checkpoint` only when evidence shows the current approach should be abandoned and continuing with ordinary edits would be worse than returning to an earlier decision boundary. Typical signals include:

- the approach conflicts with the architecture or a newly discovered constraint;
- tests or investigation invalidate its core assumption;
- the implementation has accumulated broad changes but the better solution starts from an earlier state;
- repeated fixes are treating symptoms and a materially different approach is needed.

Restoration is terminal for the current agent loop. Pi summarizes the abandoned branch, navigates to the ancestor session node, restores the Git-backed workspace snapshot, removes later checkpoints, and starts a continuation turn. A turn restore also carries forward the current user request. Use the summary to retain discoveries and avoid repeating the failed approach.

Do not restore for a small typo, a localized test failure, or an edit that is simpler to correct directly. Checkpoints restore Pi's session branch and Git workspace; they cannot undo external side effects such as deployments, database writes, sent messages, or remote API mutations.
