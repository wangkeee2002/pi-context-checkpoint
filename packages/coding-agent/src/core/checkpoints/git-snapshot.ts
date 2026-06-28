import { lstat, mkdir, rm } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { GitSnapshot } from "./types.ts";

export interface ExecResult {
	stdout: string;
	stderr: string;
	code: number;
}

export type Exec = (
	command: string,
	args: string[],
	options?: { cwd?: string; signal?: AbortSignal; timeout?: number },
) => Promise<ExecResult>;

export class GitSnapshotManager {
	private readonly exec: Exec;
	private readonly cwd: string;
	private rootCache?: string;

	constructor(exec: Exec, cwd: string) {
		this.exec = exec;
		this.cwd = cwd;
	}

	async root(): Promise<string> {
		if (this.rootCache) return this.rootCache;
		this.rootCache = (await this.git(["rev-parse", "--show-toplevel"], this.cwd)).trim();
		return this.rootCache;
	}

	async indexPath(sessionId: string): Promise<string> {
		const root = await this.root();
		const value = (
			await this.git(["rev-parse", "--git-path", `pi-checkpoints/${sessionId}/index.json`], root)
		).trim();
		return isAbsolute(value) ? value : resolve(root, value);
	}

	refFor(sessionId: string, checkpointId: string): string {
		return `refs/pi-checkpoints/${sanitizeRefPart(sessionId)}/${sanitizeRefPart(checkpointId)}`;
	}

	async create(ref: string): Promise<GitSnapshot> {
		const root = await this.root();
		await this.assertSupportedState(root);
		const headOid = (await this.git(["rev-parse", "HEAD"], root)).trim();
		const indexTreeOid = (await this.git(["write-tree"], root)).trim();
		const indexPath = await this.temporaryIndexPath(ref);
		await mkdir(dirname(indexPath), { recursive: true });

		try {
			await this.gitWithIndex(indexPath, ["read-tree", "HEAD"], root);
			await this.gitWithIndex(indexPath, ["add", "-A", "--", "."], root);
			const worktreeTreeOid = (await this.gitWithIndex(indexPath, ["write-tree"], root)).trim();
			const commitOid = (
				await this.gitWithIdentity(
					["commit-tree", worktreeTreeOid, "-p", headOid, "-m", `pi checkpoint ${ref}`],
					root,
				)
			).trim();
			await this.git(["update-ref", ref, commitOid], root);
			return { gitRef: ref, headOid, indexTreeOid, worktreeTreeOid };
		} finally {
			await rm(indexPath, { force: true });
		}
	}

	async exists(ref: string): Promise<boolean> {
		const root = await this.root();
		const result = await this.exec("git", ["show-ref", "--verify", "--quiet", ref], { cwd: root });
		return result.code === 0;
	}

	async deleteRef(ref: string): Promise<void> {
		const root = await this.root();
		const result = await this.exec("git", ["update-ref", "-d", ref], { cwd: root });
		if (result.code !== 0) throw new Error(result.stderr.trim() || `Unable to delete ${ref}`);
	}

	async restore(snapshot: GitSnapshot): Promise<void> {
		const root = await this.root();
		await this.assertSupportedState(root);
		const currentHead = (await this.git(["rev-parse", "HEAD"], root)).trim();
		if (currentHead !== snapshot.headOid) {
			throw new Error("HEAD changed after this checkpoint; refusing to rewrite committed history");
		}
		if (!(await this.exists(snapshot.gitRef))) throw new Error(`Git snapshot is missing: ${snapshot.gitRef}`);

		await this.removeNonIgnoredUntracked(root);
		await this.git(["restore", `--source=${snapshot.gitRef}`, "--worktree", "--", "."], root);
		await this.git(["read-tree", snapshot.indexTreeOid], root);
		const actualTree = await this.captureWorktreeTree(root);
		if (actualTree !== snapshot.worktreeTreeOid) {
			throw new Error(`Restored tree mismatch: expected ${snapshot.worktreeTreeOid}, got ${actualTree}`);
		}
	}

	private async captureWorktreeTree(root: string): Promise<string> {
		const indexPath = await this.temporaryIndexPath(`verify-${Date.now()}`);
		await mkdir(dirname(indexPath), { recursive: true });
		try {
			await this.gitWithIndex(indexPath, ["read-tree", "HEAD"], root);
			await this.gitWithIndex(indexPath, ["add", "-A", "--", "."], root);
			return (await this.gitWithIndex(indexPath, ["write-tree"], root)).trim();
		} finally {
			await rm(indexPath, { force: true });
		}
	}

	private async removeNonIgnoredUntracked(root: string): Promise<void> {
		const output = await this.git(["ls-files", "--others", "--exclude-standard", "-z"], root);
		for (const path of output.split("\0").filter(Boolean)) {
			const absolute = resolve(root, path);
			const rel = relative(root, absolute);
			if (rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
				throw new Error(`Unsafe untracked path from Git: ${path}`);
			}
			try {
				await lstat(absolute);
				await rm(absolute, { recursive: true, force: true });
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
		}
	}

	private async assertSupportedState(root: string): Promise<void> {
		await this.git(["rev-parse", "--verify", "HEAD"], root);
		const unmerged = (await this.git(["ls-files", "-u"], root)).trim();
		if (unmerged) throw new Error("Unmerged index entries are not supported");
		const submodules = (await this.git(["submodule", "status"], root)).trim();
		if (submodules) throw new Error("Submodules are not supported by this checkpoint MVP");
	}

	private async temporaryIndexPath(key: string): Promise<string> {
		const root = await this.root();
		const path = (await this.git(["rev-parse", "--git-path", "pi-checkpoints/tmp"], root)).trim();
		const directory = isAbsolute(path) ? path : resolve(root, path);
		return resolve(directory, `${sanitizeRefPart(key)}-${process.pid}-${Date.now()}.index`);
	}

	private async git(args: string[], cwd: string): Promise<string> {
		const result = await this.exec("git", args, { cwd });
		if (result.code !== 0) throw new Error(result.stderr.trim() || `git ${args.join(" ")} failed`);
		return result.stdout;
	}

	private async gitWithIndex(indexPath: string, args: string[], cwd: string): Promise<string> {
		return this.envGit([`GIT_INDEX_FILE=${indexPath}`, "git", ...args], cwd);
	}

	private async gitWithIdentity(args: string[], cwd: string): Promise<string> {
		return this.envGit(
			[
				"GIT_AUTHOR_NAME=pi-checkpoint",
				"GIT_AUTHOR_EMAIL=pi-checkpoint@local",
				"GIT_COMMITTER_NAME=pi-checkpoint",
				"GIT_COMMITTER_EMAIL=pi-checkpoint@local",
				"git",
				...args,
			],
			cwd,
		);
	}

	private async envGit(args: string[], cwd: string): Promise<string> {
		const result = await this.exec("env", args, { cwd });
		if (result.code !== 0) throw new Error(result.stderr.trim() || `${args.join(" ")} failed`);
		return result.stdout;
	}
}

function sanitizeRefPart(value: string): string {
	return value.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/^[-.]+|[-.]+$/g, "") || "checkpoint";
}
