import { chmod, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { CheckpointIndex, CheckpointRecord } from "./types.ts";

const CURRENT_VERSION = 2 as const;

export class CheckpointStore {
	readonly path: string;
	readonly sessionId: string;
	private queue: Promise<unknown> = Promise.resolve();

	constructor(path: string, sessionId: string) {
		this.path = path;
		this.sessionId = sessionId;
	}

	async read(): Promise<CheckpointIndex> {
		try {
			const raw = await readFile(this.path, "utf8");
			const parsed = JSON.parse(raw) as Partial<CheckpointIndex>;
			if (
				parsed.version !== CURRENT_VERSION ||
				parsed.sessionId !== this.sessionId ||
				!Array.isArray(parsed.checkpoints)
			) {
				throw new Error(`Invalid checkpoint index: ${this.path}`);
			}
			return parsed as CheckpointIndex;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return this.empty();
			throw error;
		}
	}

	async update(mutator: (index: CheckpointIndex) => void | Promise<void>): Promise<CheckpointIndex> {
		const operation = this.queue.then(async () => {
			const index = await this.read();
			await mutator(index);
			await this.writeAtomic(index);
			return index;
		});
		this.queue = operation.catch(() => undefined);
		return operation;
	}

	async add(record: CheckpointRecord): Promise<void> {
		await this.update((index) => {
			if (index.checkpoints.some((item) => item.id === record.id)) {
				throw new Error(`Checkpoint already exists: ${record.id}`);
			}
			index.checkpoints.push(record);
		});
	}

	async replace(checkpoints: CheckpointRecord[]): Promise<void> {
		await this.update((index) => {
			index.checkpoints = checkpoints;
		});
	}

	async removeFile(): Promise<void> {
		const operation = this.queue.then(() => rm(this.path, { force: true }));
		this.queue = operation.catch(() => undefined);
		await operation;
	}

	private empty(): CheckpointIndex {
		return { version: CURRENT_VERSION, sessionId: this.sessionId, checkpoints: [] };
	}

	private async writeAtomic(index: CheckpointIndex): Promise<void> {
		await mkdir(dirname(this.path), { recursive: true });
		const temporary = `${this.path}.${process.pid}.${Date.now()}.tmp`;
		const handle = await open(temporary, "wx", 0o600);
		try {
			await handle.writeFile(`${JSON.stringify(index, null, 2)}\n`, "utf8");
			await handle.sync();
		} finally {
			await handle.close();
		}
		await rename(temporary, this.path);
		await chmod(this.path, 0o600);
	}
}
