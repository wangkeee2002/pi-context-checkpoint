interface CheckpointRecordBase {
	id: string;
	note: string;
	userEntryId: string;
	gitRef: string;
	headOid: string;
	indexTreeOid: string;
	worktreeTreeOid: string;
	createdAt: string;
}

export interface LocalCheckpointRecord extends CheckpointRecordBase {
	kind: "local";
	anchorEntryId: string | null;
	toolCallId: string;
}

export interface TurnCheckpointRecord extends CheckpointRecordBase {
	kind: "turn";
	anchorEntryId: string;
	toolCallId: null;
}

export type CheckpointRecord = LocalCheckpointRecord | TurnCheckpointRecord;

export interface CheckpointIndex {
	version: 2;
	sessionId: string;
	checkpoints: CheckpointRecord[];
}

export interface GitSnapshot {
	gitRef: string;
	headOid: string;
	indexTreeOid: string;
	worktreeTreeOid: string;
}

export interface SessionEntryLike {
	id: string;
	type: string;
	message?: {
		role?: string;
		toolCallId?: string;
	};
}
