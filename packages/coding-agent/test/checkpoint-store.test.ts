import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CheckpointStore } from "../src/core/checkpoints/store.ts";
import type { CheckpointRecord } from "../src/core/checkpoints/types.ts";

const temporaryDirectories: string[] = [];

afterEach(async () => {
	for (const directory of temporaryDirectories.splice(0)) await rm(directory, { recursive: true, force: true });
});

describe("CheckpointStore", () => {
	it("writes and updates a checkpoint index atomically", async () => {
		const directory = await mkdtemp(join(tmpdir(), "pi-checkpoint-store-"));
		temporaryDirectories.push(directory);
		const path = join(directory, "index.json");
		const store = new CheckpointStore(path, "session-1");
		const record: CheckpointRecord = {
			id: "cp_1",
			kind: "local",
			note: "safe point",
			userEntryId: "u1",
			anchorEntryId: null,
			toolCallId: "call-1",
			gitRef: "refs/test/cp_1",
			headOid: "head",
			indexTreeOid: "index",
			worktreeTreeOid: "worktree",
			createdAt: new Date(0).toISOString(),
		};

		await store.add(record);
		await store.update((index) => {
			index.checkpoints[0]!.anchorEntryId = "tool-result-1";
		});

		expect((await store.read()).checkpoints[0]?.anchorEntryId).toBe("tool-result-1");
		expect(await readFile(path, "utf8")).toMatch(/"version": 2/);
	});
});
