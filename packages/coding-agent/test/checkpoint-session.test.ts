import { describe, expect, it } from "vitest";
import {
	availableLocalCheckpoints,
	availableTurnCheckpoints,
	findToolResultAnchor,
	latestUserEntryId,
} from "../src/core/checkpoints/session.ts";
import type { CheckpointRecord, SessionEntryLike } from "../src/core/checkpoints/types.ts";

const branch: SessionEntryLike[] = [
	{ id: "u1", type: "message", message: { role: "user" } },
	{ id: "a", type: "message", message: { role: "assistant" } },
	{ id: "u2", type: "message", message: { role: "user" } },
	{ id: "c", type: "message", message: { role: "toolResult", toolCallId: "call-c" } },
	{ id: "d", type: "message", message: { role: "toolResult", toolCallId: "call-d" } },
];

function record(
	id: string,
	userEntryId: string,
	anchorEntryId: string,
	kind: "local" | "turn" = "local",
): CheckpointRecord {
	const common = {
		id,
		note: id,
		userEntryId,
		anchorEntryId,
		gitRef: `refs/test/${id}`,
		headOid: "head",
		indexTreeOid: "index",
		worktreeTreeOid: "worktree",
		createdAt: new Date(0).toISOString(),
	};
	if (kind === "turn") return { ...common, kind: "turn", toolCallId: null };
	return { ...common, kind: "local", toolCallId: `call-${id}` };
}

describe("checkpoint session ancestry", () => {
	it("finds the latest real user entry", () => {
		expect(latestUserEntryId(branch)).toBe("u2");
	});

	it("lists only current-user checkpoints on the active ancestor branch", () => {
		const records = [
			record("a", "u1", "a"),
			record("c", "u2", "c"),
			record("d", "u2", "d"),
			record("x", "u2", "sibling"),
		];
		expect(availableLocalCheckpoints(records, branch, "u2").map((item) => item.id)).toEqual(["c", "d"]);
	});

	it("lists only completed earlier turns during the cross-turn restore window", () => {
		const records = [
			record("turn-1", "u1", "a", "turn"),
			record("local-2", "u2", "c"),
			record("turn-2", "u2", "d", "turn"),
			record("sibling", "u1", "other", "turn"),
		];
		expect(availableTurnCheckpoints(records, branch, "u2").map((item) => item.id)).toEqual(["turn-1"]);
	});

	it("finds a safe checkpoint anchor at the completed tool result", () => {
		expect(findToolResultAnchor(branch, "call-c")).toBe("c");
	});
});
