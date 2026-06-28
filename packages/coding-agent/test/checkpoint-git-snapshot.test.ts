import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { type Exec, GitSnapshotManager } from "../src/core/checkpoints/git-snapshot.ts";

const execFileAsync = promisify(execFile);

const exec: Exec = async (command, args, options) => {
	try {
		const result = await execFileAsync(command, args, {
			cwd: options?.cwd,
			encoding: "utf8",
			maxBuffer: 10 * 1024 * 1024,
		});
		return { stdout: result.stdout, stderr: result.stderr, code: 0 };
	} catch (error) {
		const failure = error as Error & { stdout?: string; stderr?: string; code?: number };
		return { stdout: failure.stdout ?? "", stderr: failure.stderr ?? failure.message, code: failure.code ?? 1 };
	}
};

async function git(cwd: string, args: string[]): Promise<string> {
	const result = await exec("git", args, { cwd });
	if (result.code !== 0) throw new Error(result.stderr);
	return result.stdout;
}

const temporaryDirectories: string[] = [];

afterEach(async () => {
	for (const directory of temporaryDirectories.splice(0)) {
		await rm(directory, { recursive: true, force: true });
	}
});

describe("GitSnapshotManager", () => {
	it("round-trips worktree, index, and non-ignored untracked files", async () => {
		const root = await mkdtemp(join(tmpdir(), "pi-checkpoint-git-"));
		temporaryDirectories.push(root);
		await git(root, ["init", "-q"]);
		await git(root, ["config", "user.name", "Checkpoint Test"]);
		await git(root, ["config", "user.email", "checkpoint@example.test"]);
		await writeFile(join(root, ".gitignore"), "ignored.txt\n", "utf8");
		await writeFile(join(root, "tracked.txt"), "base\n", "utf8");
		await git(root, ["add", "."]);
		await git(root, ["commit", "-qm", "initial"]);

		await writeFile(join(root, "tracked.txt"), "checkpoint tracked\n", "utf8");
		await writeFile(join(root, "staged.txt"), "checkpoint staged\n", "utf8");
		await writeFile(join(root, "untracked.txt"), "checkpoint untracked\n", "utf8");
		await writeFile(join(root, "ignored.txt"), "ignored before\n", "utf8");
		await git(root, ["add", "staged.txt"]);

		const manager = new GitSnapshotManager(exec, root);
		const ref = manager.refFor("session-test", "cp-test");
		const snapshot = await manager.create(ref);

		await writeFile(join(root, "tracked.txt"), "later tracked\n", "utf8");
		await writeFile(join(root, "staged.txt"), "later staged\n", "utf8");
		await writeFile(join(root, "untracked.txt"), "later untracked\n", "utf8");
		await writeFile(join(root, "later.txt"), "must disappear\n", "utf8");
		await writeFile(join(root, "ignored.txt"), "ignored after\n", "utf8");

		await manager.restore(snapshot);

		expect(await readFile(join(root, "tracked.txt"), "utf8")).toBe("checkpoint tracked\n");
		expect(await readFile(join(root, "staged.txt"), "utf8")).toBe("checkpoint staged\n");
		expect(await readFile(join(root, "untracked.txt"), "utf8")).toBe("checkpoint untracked\n");
		expect(await readFile(join(root, "ignored.txt"), "utf8")).toBe("ignored after\n");
		expect((await git(root, ["diff", "--cached", "--name-only"])).trim()).toBe("staged.txt");
		expect(await git(root, ["status", "--short"])).toMatch(/\?\? untracked\.txt/);
		await expect(readFile(join(root, "later.txt"), "utf8")).rejects.toThrow();
	});
});
