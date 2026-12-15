/**
 * Messages the server pushes to the browser over Server-Sent Events (/api/live).
 * Item types are derived from the generated API types, narrowed to the selected fields.
 */
import type { APP_FIELDS, DATASET_FIELDS, JOB_FIELDS, NFS_FIELDS, POOL_FIELDS, SMB_FIELDS, SNAPSHOT_TASK_FIELDS, SYSTEM_FIELDS } from './api/fields.ts';
import type { QueryItem, Result, Selected } from './api/types.ts';

/** `usable_left`: what datasets can still write (the root dataset's available space, after RAIDZ parity); `free` is raw disk space. Absent when it could not be read. */
export type Pool = Selected<'pool.query', (typeof POOL_FIELDS)[number]> & { usable_left?: number | null };
export type Job = Selected<'core.get_jobs', (typeof JOB_FIELDS)[number]>;
export type Alert = QueryItem<'alert.list'>;
export type Dataset = Selected<'pool.dataset.query', (typeof DATASET_FIELDS)[number]>;
export type SystemSummary = Pick<Result<'system.info'>, (typeof SYSTEM_FIELDS)[number]>;
export type SmbShare = Selected<'sharing.smb.query', (typeof SMB_FIELDS)[number]>;
export type NfsShare = Selected<'sharing.nfs.query', (typeof NFS_FIELDS)[number]>;
export type App = Selected<'app.query', (typeof APP_FIELDS)[number]>;
export type UpgradeSummary = Result<'app.upgrade_summary'>;
export type SnapshotTask = Selected<'pool.snapshottask.query', (typeof SNAPSHOT_TASK_FIELDS)[number]>;

/** One snapshot as the browser sees it: flattened from pool.snapshot.query by the hub. */
export interface SnapshotRow {
	/** Full name, dataset@snapshot. */
	name: string;
	snapshotName: string;
	dataset: string;
	/** Epoch ms. */
	created: number | null;
	/** Bytes only this snapshot holds (freed if it alone is deleted). */
	used: number | null;
	referenced: number | null;
	/** When TrueNAS will delete it (epoch ms), and what decides that; null: kept until deleted by hand. */
	expires: number | null;
	expiresBy: 'task' | 'property' | null;
	taskId: number | null;
	/** Datasets cloned from this snapshot. While there are any, the snapshot can't be deleted or rolled back to. */
	clones: string[];
	/** The hold tags on it ('truenas' is the one Remora and TrueNAS place); empty: not held. A held snapshot can't be deleted. */
	holds: string[];
}

export interface SnapshotListResponse {
	dataset: string;
	snapshots: SnapshotRow[];
	/** True when the dataset has more snapshots than Remora lists. */
	truncated: boolean;
}

export type LinkState = 'unconfigured' | 'fixtures' | 'idle' | 'connecting' | 'authenticating' | 'ready' | 'backoff' | 'stopped';

export interface ConnectionStatus {
	state: LinkState;
	host: string | null;
	/** API version Remora is pinned to (from the generated types). */
	apiVersion: string;
	typesGenerated: boolean;
	error: { kind: string; message: string; at: number } | null;
	/** Set when the box runs a different release than the pinned API version. */
	pinWarning: string | null;
	/** The TrueNAS certificate's expiry (epoch ms; null until seen) and whether Remora pins it. */
	certificate: { expiresAt: number | null; pinned: boolean } | null;
	/** Whether changes are possible at all (sign-in configured, write connection up), and if not, why. */
	writes: { enabled: boolean; reason: string | null };
}

/** Derived from the reporting.realtime event. Fields are null when the box didn't report them. */
export interface RealtimeSample {
	at: number;
	netRxBps: number | null;
	netTxBps: number | null;
	diskReadBps: number | null;
	diskWriteBps: number | null;
	arcHitPct: number | null;
	arcSize: number | null;
	memTotal: number | null;
	memAvailable: number | null;
	cpuPct: number | null;
}

export interface LiveSnapshot {
	connection: ConnectionStatus;
	system: SystemSummary | null;
	pools: Pool[];
	alerts: Alert[];
	jobs: Job[];
	realtime: RealtimeSample[];
	datasetsVersion: number;
	smbShares: SmbShare[];
	nfsShares: NfsShare[];
	apps: App[];
	snapshotTasks: SnapshotTask[];
	/** Bumped when a snapshot is created or deleted, so open lists reload. */
	snapshotsVersion: number;
}

export type LiveMessage =
	| { type: 'snapshot'; data: LiveSnapshot }
	| { type: 'connection'; data: ConnectionStatus }
	| { type: 'system'; data: SystemSummary | null }
	| { type: 'pools'; data: Pool[] }
	| { type: 'alerts'; data: Alert[] }
	| { type: 'jobs'; data: Job[] }
	| { type: 'realtime'; data: RealtimeSample }
	| { type: 'datasets-changed'; data: number }
	| { type: 'shares'; data: { smb: SmbShare[]; nfs: NfsShare[] } }
	| { type: 'apps'; data: App[] }
	| { type: 'snapshot-tasks'; data: SnapshotTask[] }
	| { type: 'snapshots-changed'; data: { version: number; datasets: string[] } };

export interface DatasetPageResponse {
	total: number;
	offset: number;
	rows: Dataset[];
}

/** Number of realtime samples kept for sparklines (about 3 minutes at the default 2 s interval). */
export const REALTIME_HISTORY = 90;
