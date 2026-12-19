/**
 * The Replication page (read-only first draft): TrueNAS's replication tasks, what each sends where, how it is triggered, what happened last, and what deserves a look.
 * Types and pure rules shared by the server's shaping and the page. **Nothing secret is here**: no SSH key, no encryption key or its file, no job arguments.
 */
import { describeLifetime, describeSchedule, taskState, type TaskState } from './snapshots.ts';

export interface ReplicationPeer {
	/** The SSH connection's name in TrueNAS (the keychain credential), or null for LOCAL. */
	credential: string | null;
	host: string | null;
	port: number | null;
	username: string | null;
}

export interface ReplicationRun {
	/** The job now running for this task, if any (`state` is RUNNING, WAITING…). */
	state: string;
	/** 0-100, or null when TrueNAS gave none. */
	percent: number | null;
	description: string | null;
	startedAt: number | null;
}

export interface ReplicationTask {
	id: number;
	name: string;
	enabled: boolean;
	direction: 'PUSH' | 'PULL';
	transport: 'SSH' | 'SSH+NETCAT' | 'LOCAL' | string;
	peer: ReplicationPeer;
	sourceDatasets: string[];
	targetDataset: string;
	recursive: boolean;
	exclude: string[];
	/** Runs by itself: on a schedule, or after the periodic snapshot tasks it is bound to. */
	auto: boolean;
	/** In words: "daily at 00:00", "after its snapshot tasks", "when run by hand". */
	trigger: string;
	/** The periodic snapshot tasks that feed it, with whether each is on. */
	snapshotTasks: { id: number; dataset: string; enabled: boolean }[];
	/** The snapshot names it sends (push: `also_include_naming_schema` and the tasks' schemas; pull: `naming_schema`; or a regex). */
	namingSchemas: string[];
	nameRegex: string | null;
	retention: string;
	/** TrueNAS's own retention setting, for the edit form: SOURCE, NONE or CUSTOM (with a value and unit). */
	retentionPolicy: string | null;
	lifetimeValue: number | null;
	lifetimeUnit: string | null;
	/** The task's own schedule when it has one (an automatic task with no snapshot task bound), as TrueNAS returned it. */
	cron: Record<string, unknown> | null;
	properties: boolean;
	fullReplication: boolean;
	readonly: string;
	compression: string | null;
	speedLimit: number | null;
	retries: number;
	/** The datasets are encrypted on the target by this task (the key itself is never read). */
	encrypted: boolean;
	allowFromScratch: boolean;
	holdPending: boolean;
	state: TaskState;
	run: ReplicationRun | null;
}

export interface ReplicationConfig {
	/** How many replications may run at once (null: unlimited). */
	maxParallel: number | null;
}

export interface ReplicationNote {
	tone: 'bad' | 'warn' | 'info';
	text: string;
	task?: string;
}

export interface ReplicationResponse {
	tasks: ReplicationTask[] | null;
	config: ReplicationConfig | null;
	notes: ReplicationNote[];
	problems: string[];
	readAt: number;
}

export const replicationState = taskState;

/** "tank/data → backup/data", or several sources. */
export function route(t: Pick<ReplicationTask, 'direction' | 'sourceDatasets' | 'targetDataset' | 'peer' | 'transport'>): string {
	const sources = t.sourceDatasets.length > 2 ? `${t.sourceDatasets.slice(0, 2).join(', ')} and ${t.sourceDatasets.length - 2} more` : t.sourceDatasets.join(', ');
	const remote = t.transport !== 'LOCAL' && t.peer.host ? ` on ${t.peer.host}` : '';
	return t.direction === 'PUSH' ? `${sources} → ${t.targetDataset}${remote}` : `${sources}${remote} → ${t.targetDataset}`;
}

export function retentionText(policy: unknown, value: unknown, unit: unknown): string {
	switch (policy) {
		case 'SOURCE':
			return 'same as the source';
		case 'CUSTOM':
			return `keeps ${describeLifetime(value, unit)}`;
		case 'NONE':
			return 'keeps all on the target';
		default:
			return '–';
	}
}

export function triggerText(auto: boolean, schedule: unknown, hasSnapshotTasks: boolean): string {
	if (!auto) return 'when run by hand';
	if (schedule && typeof schedule === 'object') return describeSchedule(schedule);
	return hasSnapshotTasks ? 'after its snapshot tasks run' : 'automatic';
}

const DAY = 86_400_000;

/** What deserves a look: a failed task, one whose snapshot tasks are off, one that has not finished a run for a long time, and options that can destroy data on the target. */
export function replicationNotes(tasks: readonly ReplicationTask[], now: number): ReplicationNote[] {
	const notes: ReplicationNote[] = [];
	for (const t of tasks) {
		if (t.state.state === 'ERROR') notes.push({ tone: 'bad', task: t.name, text: `${t.name} failed${t.state.error ? `: ${t.state.error.replace(/[.\s]+$/, '')}` : ''}.` });
		if (!t.enabled) continue;
		if (t.auto && t.snapshotTasks.length > 0 && t.snapshotTasks.every((s) => !s.enabled)) notes.push({ tone: 'warn', task: t.name, text: `${t.name} is bound to periodic snapshot tasks that are all switched off, so nothing new is made to send.` });
		else if (t.auto && t.state.at !== null && t.state.state === 'FINISHED' && now - t.state.at > 7 * DAY) notes.push({ tone: 'warn', task: t.name, text: `${t.name} last finished more than a week ago.` });
		if (t.allowFromScratch) notes.push({ tone: 'info', task: t.name, text: `${t.name} may destroy the snapshots on the target and start over if none of them match the source.` });
		if (t.retention === 'keeps all on the target') notes.push({ tone: 'info', task: t.name, text: `${t.name} never removes old snapshots from the target.` });
	}
	return notes;
}
