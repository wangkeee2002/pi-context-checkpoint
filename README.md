# Pi Context Checkpoint

Autonomous agent context management and recovery powered by Pi Session Trees and Git checkpoints.

This project extends the [Pi coding agent](https://github.com/earendil-works/pi) with a checkpoint system that lets an agent preserve useful states, recognize abandoned approaches, and return to an earlier conversation and workspace state without carrying the entire failed path forward.

## Highlights

- **Session-aware recovery**: checkpoints are attached to ancestor nodes in Pi's Session Tree, so recovery rewinds both the conversation branch and the working tree.
- **Git-backed workspace snapshots**: tracked, staged, unstaged, and non-ignored untracked files are captured in hidden Git refs without creating user-facing commits.
- **Two checkpoint lifetimes**:
  - `local` checkpoints support experimentation inside one ReAct loop.
  - `turn` checkpoints are created automatically after completed agent runs and support recovery across user turns.
- **Agent-directed policy**: a bundled skill teaches the agent when to checkpoint, inspect history, or abandon an invalid path.
- **Ancestor-only restoration**: the agent can only move backward along the active branch; sibling and descendant jumps are intentionally excluded.

## Agent Tools

The extension adds three tools to Pi:

### `create_checkpoint`

Creates a local checkpoint at a meaningful decision boundary.

```json
{
  "note": "Authentication flow analyzed; implementation has not started"
}
```

### `list_checkpoints`

Returns the checkpoints currently eligible for restoration. The response reports either `turn` or `local` mode depending on the current lifecycle stage.

### `restore_checkpoint`

Restores a checkpoint returned by `list_checkpoints`.

```json
{
  "checkpoint_id": "cp_12ab34cd"
}
```

Pi summarizes useful discoveries from the abandoned branch, navigates to the checkpoint's Session Tree node, restores the Git snapshot, removes later checkpoints, and starts a continuation turn.

## Example

```text
User: Analyze the authentication module.
Agent: ...analysis of approach A...
       [automatic turn checkpoint]

User: That was the wrong module. Analyze the authorization module instead.
Agent: Detects that the previous turn is invalid
       -> list_checkpoints
       -> restore_checkpoint
       -> continues from the earlier state with the corrected request
```

Within a single task, the same mechanism can preserve an analysis result before risky implementation work:

```text
inspect code -> establish design -> create_checkpoint -> implement
                                                |
                                   restore if the approach fails
```

## How It Works

```mermaid
flowchart LR
    U[User request] --> A[Agent loop]
    A --> L[Local checkpoints]
    A --> T[Automatic turn checkpoint]
    U2[Next user request] --> D{Reject earlier work?}
    D -->|No| A2[Continue normally]
    D -->|Yes| V[List eligible ancestors]
    V --> R[Restore Session Tree + Git snapshot]
    R --> A2
```

Checkpoint metadata is stored separately from the conversation under Git's internal directory. Workspace snapshots use hidden refs under `refs/pi-checkpoints/`; they do not modify the current branch or add commits to project history.

## Build and Run

Requirements:

- Node.js 22.19 or later
- Git

Install dependencies and build:

```bash
git clone https://github.com/wangkeee2002/pi-context-checkpoint.git
cd pi-context-checkpoint
npm install --ignore-scripts
npm run build
```

Run the modified Pi inside another Git repository:

```bash
cd /path/to/your-project
node /path/to/pi-context-checkpoint/packages/coding-agent/dist/cli.js
```

The three checkpoint tools and the `checkpoint-workflow` skill are loaded automatically in both CLI and RPC modes.

## Development

```bash
npm run check

cd packages/coding-agent
node node_modules/vitest/dist/cli.js --run \
  test/checkpoint-extension.test.ts \
  test/checkpoint-git-snapshot.test.ts \
  test/checkpoint-session.test.ts \
  test/checkpoint-store.test.ts \
  test/suite/checkpoint-turn.test.ts
```

Core implementation:

- `packages/coding-agent/src/core/checkpoints/extension.ts`
- `packages/coding-agent/src/core/checkpoints/git-snapshot.ts`
- `packages/coding-agent/src/core/checkpoints/session.ts`
- `packages/coding-agent/src/core/checkpoints/store.ts`
- `packages/coding-agent/src/core/checkpoints/skill/SKILL.md`

## Safety and Limitations

- The working directory must be a Git repository with at least one commit.
- Restoring a checkpoint never rewrites committed history and is rejected if `HEAD` changed after snapshot creation.
- Unmerged index entries and submodules are not supported by this implementation.
- Checkpoints cannot undo external side effects such as deployments, database writes, messages, or remote API operations.
- Recovery is restricted to ancestors of the active Session Tree branch.

## Upstream and License

Built on [earendil-works/pi](https://github.com/earendil-works/pi). The upstream project and this derivative are distributed under the MIT License; see [LICENSE](LICENSE).
