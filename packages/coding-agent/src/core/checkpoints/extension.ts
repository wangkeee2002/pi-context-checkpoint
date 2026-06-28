import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { getPackageDir, isBunBinary } from "../../config.ts";
import { GitSnapshotManager } from "./git-snapshot.ts";
import {
	availableLocalCheckpoints,
	availableTurnCheckpoints,
	findToolResultAnchor,
	latestUserEntryId,
} from "./session.ts";
import { CheckpointStore } from "./store.ts";
import type { CheckpointRecord, LocalCheckpointRecord, SessionEntryLike } from "./types.ts";

const CREATE_TOOL = "create_checkpoint";
const LIST_TOOL = "list_checkpoints";
const RESTORE_TOOL = "restore_checkpoint";
const TURN_WINDOW_SAFE_TOOLS = new Set(["read", "grep", "find", "ls", LIST_TOOL, RESTORE_TOOL]);

interface CurrentRequest {
	text: string;
}

interface RuntimeState {
	pendingCreates: Map<string, LocalCheckpointRecord>;
	pendingRestore?: { record: CheckpointRecord; originLeafId: string; request?: CurrentRequest };
	internalNavigation: boolean;
	turnRestoreWindow: boolean;
	currentRequest?: CurrentRequest;
}

export function ancestralCheckpointExtension(pi: ExtensionAPI) {
	const state: RuntimeState = {
		pendingCreates: new Map(),
		internalNavigation: false,
		turnRestoreWindow: false,
	};
	const serviceCache = new Map<string, Promise<{ git: GitSnapshotManager; store: CheckpointStore }>>();

	const services = (ctx: ExtensionContext) => {
		const sessionId = ctx.sessionManager.getSessionId();
		let cached = serviceCache.get(sessionId);
		if (!cached) {
			cached = (async () => {
				const git = new GitSnapshotManager((command, args, options) => pi.exec(command, args, options), ctx.cwd);
				const path = await git.indexPath(sessionId);
				return { git, store: new CheckpointStore(path, sessionId) };
			})();
			serviceCache.set(sessionId, cached);
		}
		return cached;
	};

	pi.on("resources_discover", () => ({ skillPaths: [checkpointSkillPath()] }));

	pi.registerTool({
		name: CREATE_TOOL,
		label: "Create checkpoint",
		description:
			"Create a Git-backed checkpoint in the current user request. Call it alone, after reaching a useful state and before attempting a substantially different or risky approach.",
		promptSnippet: "Save the current session point and Git workspace as a local checkpoint",
		promptGuidelines: [
			"Use create_checkpoint at meaningful decision boundaries, not after every small action.",
			"Call create_checkpoint as the only tool call in that assistant response.",
		],
		executionMode: "sequential",
		parameters: Type.Object(
			{ note: Type.String({ minLength: 1, description: "What has been achieved or established at this point" }) },
			{ additionalProperties: false },
		),
		async execute(toolCallId, params, _signal, _onUpdate, ctx) {
			try {
				const branch = ctx.sessionManager.getBranch() as SessionEntryLike[];
				const userEntryId = latestUserEntryId(branch);
				if (!userEntryId) return failure("No user message exists in the active branch");
				const { git, store } = await services(ctx);
				const id = `cp_${randomBytes(4).toString("hex")}`;
				const snapshot = await git.create(git.refFor(ctx.sessionManager.getSessionId(), id));
				const record: LocalCheckpointRecord = {
					id,
					kind: "local",
					note: params.note.trim(),
					userEntryId,
					anchorEntryId: null,
					toolCallId,
					...snapshot,
					createdAt: new Date().toISOString(),
				};
				await store.add(record);
				state.pendingCreates.set(toolCallId, record);
				return success(`Checkpoint ${id} captured. It becomes restorable after this tool result is saved.`, {
					checkpointId: id,
				});
			} catch (error) {
				return failure(errorMessage(error));
			}
		},
	});

	pi.registerTool({
		name: LIST_TOOL,
		label: "List checkpoints",
		description:
			"List currently restorable checkpoints. Before modifying a new user request, this lists completed turn checkpoints; after modification begins, it lists only local checkpoints from the current request.",
		promptSnippet: "List checkpoints currently eligible for backward restoration",
		promptGuidelines: [
			"At the start of each real user request, first judge whether the user is rejecting or undoing earlier completed work.",
			"Only call list_checkpoints for cross-turn recovery when the new request indicates earlier work may be unwanted.",
		],
		executionMode: "sequential",
		parameters: Type.Object({}, { additionalProperties: false }),
		async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
			try {
				const { git, store } = await services(ctx);
				const branch = ctx.sessionManager.getBranch() as SessionEntryLike[];
				const userEntryId = latestUserEntryId(branch);
				const records = state.turnRestoreWindow
					? availableTurnCheckpoints((await store.read()).checkpoints, branch, userEntryId)
					: availableLocalCheckpoints((await store.read()).checkpoints, branch, userEntryId);
				const checkpoints = [] as Array<{ checkpoint_id: string; note: string }>;
				const warnings: string[] = [];
				for (const record of records) {
					if (await git.exists(record.gitRef)) checkpoints.push({ checkpoint_id: record.id, note: record.note });
					else warnings.push(`${record.id} metadata exists, but its Git snapshot is missing`);
				}
				const mode = state.turnRestoreWindow ? "turn" : "local";
				return success(JSON.stringify({ mode, checkpoints, ...(warnings.length ? { warnings } : {}) }, null, 2), {
					mode,
					checkpoints,
					warnings,
				});
			} catch (error) {
				return failure(errorMessage(error));
			}
		},
	});

	pi.registerTool({
		name: RESTORE_TOOL,
		label: "Restore checkpoint",
		description:
			"Restore a checkpoint returned by list_checkpoints. Turn checkpoints discard completed earlier turns while preserving the current user request; local checkpoints discard only the current approach.",
		promptSnippet: "Return to an ancestor checkpoint and continue with a different approach",
		promptGuidelines: [
			"Call list_checkpoints immediately before restore_checkpoint.",
			"Use restore_checkpoint only when abandoning the current approach, not as a substitute for ordinary edits.",
		],
		executionMode: "sequential",
		parameters: Type.Object(
			{ checkpoint_id: Type.String({ minLength: 1, description: "An ID returned by list_checkpoints" }) },
			{ additionalProperties: false },
		),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			try {
				if (state.pendingRestore) return failure("Another checkpoint restore is already pending", true);
				const { git, store } = await services(ctx);
				const branch = ctx.sessionManager.getBranch() as SessionEntryLike[];
				const userEntryId = latestUserEntryId(branch);
				const records = state.turnRestoreWindow
					? availableTurnCheckpoints((await store.read()).checkpoints, branch, userEntryId)
					: availableLocalCheckpoints((await store.read()).checkpoints, branch, userEntryId);
				const record = records.find((item) => item.id === params.checkpoint_id);
				if (!record)
					return failure(
						`Checkpoint is not available in the current ${state.turnRestoreWindow ? "turn" : "local"} restore window: ${params.checkpoint_id}`,
						true,
					);
				if (!(await git.exists(record.gitRef))) return failure(`Git snapshot is missing for ${record.id}`, true);
				const originLeafId = ctx.sessionManager.getLeafId();
				if (!originLeafId) return failure("The session has no active leaf", true);
				state.pendingRestore = {
					record,
					originLeafId,
					...(record.kind === "turn" && state.currentRequest ? { request: state.currentRequest } : {}),
				};
				return {
					...success(`Restore to ${record.id} scheduled. The current branch will be summarized before rollback.`, {
						checkpointId: record.id,
					}),
					terminate: true,
				};
			} catch (error) {
				return failure(errorMessage(error), true);
			}
		},
	});

	pi.on("tool_call", async (event) => {
		if (state.turnRestoreWindow && !TURN_WINDOW_SAFE_TOOLS.has(event.toolName)) {
			state.turnRestoreWindow = false;
		}
		if (state.pendingCreates.size > 0 && event.toolName === CREATE_TOOL) {
			return { block: true, reason: "Only one checkpoint may be created per assistant response" };
		}
		if (state.pendingCreates.size > 0 && !TURN_WINDOW_SAFE_TOOLS.has(event.toolName)) {
			return {
				block: true,
				reason: "A checkpoint was already captured in this response; mutate files in the next turn",
			};
		}
		if (state.pendingRestore && event.toolName !== RESTORE_TOOL) {
			return { block: true, reason: "A checkpoint restore is pending" };
		}
	});

	pi.on("turn_end", async (event, ctx) => {
		if (state.pendingCreates.size === 0) return;
		const toolCallIds = new Set(event.toolResults.map((result) => result.toolCallId));
		const branch = ctx.sessionManager.getBranch() as SessionEntryLike[];
		const { store } = await services(ctx);
		for (const [toolCallId, pending] of state.pendingCreates) {
			if (!toolCallIds.has(toolCallId)) continue;
			const anchorEntryId = findToolResultAnchor(branch, toolCallId);
			if (!anchorEntryId) continue;
			await store.update((index) => {
				const record = index.checkpoints.find((item) => item.id === pending.id);
				if (record) record.anchorEntryId = anchorEntryId;
			});
			state.pendingCreates.delete(toolCallId);
		}
	});

	pi.on("agent_end", async (event, ctx) => {
		const pending = state.pendingRestore;
		if (pending) {
			state.pendingRestore = undefined;
			const { git, store } = await services(ctx);
			const sessionId = ctx.sessionManager.getSessionId();
			const recoveryId = `recovery-${randomBytes(4).toString("hex")}`;
			const recovery = await git.create(git.refFor(sessionId, recoveryId));
			let navigated = false;
			try {
				state.internalNavigation = true;
				const result = await ctx.navigateTree(pending.record.anchorEntryId!, {
					summarize: true,
					customInstructions:
						"Preserve failed approaches and their causes, useful discoveries, constraints learned, and approaches that should not be repeated. Clearly distinguish restored workspace state from abandoned work.",
					label: `restored-${pending.record.id}`,
				});
				if (result.cancelled) throw new Error("Pi cancelled session tree navigation");
				navigated = true;
				await git.restore(pending.record);

				const index = await store.read();
				const targetPosition = index.checkpoints.findIndex((item) => item.id === pending.record.id);
				const kept = targetPosition >= 0 ? index.checkpoints.slice(0, targetPosition + 1) : [pending.record];
				const removed = index.checkpoints.filter((item) => !kept.some((candidate) => candidate.id === item.id));
				await store.replace(kept);
				for (const record of removed) await git.deleteRef(record.gitRef).catch(() => undefined);
				await git.deleteRef(recovery.gitRef).catch(() => undefined);
				state.turnRestoreWindow = false;

				ctx.ui.notify(`Workspace restored to ${pending.record.id} (${pending.record.note})`, "info");
			} catch (error) {
				try {
					await git.restore(recovery);
					if (navigated) await ctx.navigateTree(pending.originLeafId, { summarize: false });
				} finally {
					await git.deleteRef(recovery.gitRef).catch(() => undefined);
				}
				ctx.ui.notify(`Checkpoint restore failed: ${errorMessage(error)}`, "error");
			} finally {
				state.internalNavigation = false;
			}
			return;
		}

		if (!completedNormally(event.messages)) return;
		try {
			const branch = ctx.sessionManager.getBranch() as SessionEntryLike[];
			const userEntryId = latestUserEntryId(branch);
			const anchorEntryId = ctx.sessionManager.getLeafId();
			if (!userEntryId || !anchorEntryId) return;
			const { git, store } = await services(ctx);
			const index = await store.read();
			if (index.checkpoints.some((record) => record.kind === "turn" && record.anchorEntryId === anchorEntryId)) {
				return;
			}
			const id = `turn_${randomBytes(4).toString("hex")}`;
			const snapshot = await git.create(git.refFor(ctx.sessionManager.getSessionId(), id));
			await store.add({
				id,
				kind: "turn",
				note: turnCheckpointNote(state.currentRequest?.text),
				userEntryId,
				anchorEntryId,
				toolCallId: null,
				...snapshot,
				createdAt: new Date().toISOString(),
			});
		} catch (error) {
			ctx.ui.notify(`Turn checkpoint was not created: ${errorMessage(error)}`, "warning");
		}
	});

	pi.on("session_before_tree", async (_event, ctx) => {
		if (state.internalNavigation) return;
		try {
			const { store } = await services(ctx);
			if ((await store.read()).checkpoints.length > 0) {
				ctx.ui.notify(
					"Manual /tree navigation is disabled while checkpoint state exists; use restore_checkpoint",
					"warning",
				);
				return { cancel: true };
			}
		} catch {
			// Do not break Pi's tree UI merely because checkpoint metadata cannot be read.
		}
	});

	pi.on("input", async (event, ctx) => {
		if (event.source === "extension") return;
		state.currentRequest = { text: event.text };
		state.turnRestoreWindow = true;
		state.pendingCreates.clear();
		state.pendingRestore = undefined;
		try {
			const { git, store } = await services(ctx);
			const index = await store.read();
			const localRecords = index.checkpoints.filter((record) => record.kind === "local");
			for (const record of localRecords) await git.deleteRef(record.gitRef).catch(() => undefined);
			await store.replace(index.checkpoints.filter((record) => record.kind === "turn"));
		} catch {
			// The in-memory restore window still advances even if old local checkpoint cleanup fails.
		}
	});
}

export default ancestralCheckpointExtension;

function checkpointSkillPath(): string {
	const packageDir = getPackageDir();
	if (isBunBinary) return join(packageDir, "checkpoint-skill", "SKILL.md");
	const sourceRoot = existsSync(join(packageDir, "src")) ? "src" : "dist";
	return join(packageDir, sourceRoot, "core", "checkpoints", "skill", "SKILL.md");
}

function success(text: string, details: unknown = {}) {
	return { content: [{ type: "text" as const, text }], details };
}

function failure(message: string, terminate = false) {
	return {
		content: [{ type: "text" as const, text: `Checkpoint error: ${message}` }],
		details: { error: message },
		isError: true,
		...(terminate ? { terminate: true } : {}),
	};
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function completedNormally(messages: Array<{ role?: string; stopReason?: string }>): boolean {
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index];
		if (message?.role !== "assistant") continue;
		return message.stopReason !== "error" && message.stopReason !== "aborted";
	}
	return false;
}

function turnCheckpointNote(request: string | undefined): string {
	const normalized = request?.replace(/\s+/g, " ").trim();
	if (!normalized) return "Completed agent turn";
	const preview = normalized.length > 160 ? `${normalized.slice(0, 157)}...` : normalized;
	return `After completing: ${preview}`;
}
