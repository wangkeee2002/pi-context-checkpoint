import type { CheckpointRecord, LocalCheckpointRecord, SessionEntryLike, TurnCheckpointRecord } from "./types.ts";

export function latestUserEntryId(branch: SessionEntryLike[]): string | undefined {
	for (let index = branch.length - 1; index >= 0; index -= 1) {
		const entry = branch[index];
		if (entry?.type === "message" && entry.message?.role === "user") return entry.id;
	}
	return undefined;
}

export function findToolResultAnchor(branch: SessionEntryLike[], toolCallId: string): string | undefined {
	for (let index = branch.length - 1; index >= 0; index -= 1) {
		const entry = branch[index];
		if (
			entry?.type === "message" &&
			entry.message?.role === "toolResult" &&
			entry.message.toolCallId === toolCallId
		) {
			return entry.id;
		}
	}
	return undefined;
}

export function availableLocalCheckpoints(
	records: CheckpointRecord[],
	branch: SessionEntryLike[],
	currentUserEntryId: string | undefined,
): LocalCheckpointRecord[] {
	if (!currentUserEntryId) return [];
	const ancestors = new Set(branch.map((entry) => entry.id));
	return records.filter(
		(record) =>
			record.kind === "local" &&
			record.userEntryId === currentUserEntryId &&
			record.anchorEntryId !== null &&
			ancestors.has(record.anchorEntryId),
	) as LocalCheckpointRecord[];
}

export function availableTurnCheckpoints(
	records: CheckpointRecord[],
	branch: SessionEntryLike[],
	currentUserEntryId: string | undefined,
): TurnCheckpointRecord[] {
	if (!currentUserEntryId) return [];
	const ancestors = new Set(branch.map((entry) => entry.id));
	return records.filter(
		(record) =>
			record.kind === "turn" && record.userEntryId !== currentUserEntryId && ancestors.has(record.anchorEntryId),
	) as TurnCheckpointRecord[];
}
