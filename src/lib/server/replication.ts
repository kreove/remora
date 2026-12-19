/**
 * Turns TrueNAS's replication tasks into what the Replication page shows (`lib/replication.ts`). Read defensively: a missing field is a missing value.
 * The queries do not ask for the SSH credentials' keys, an encryption key or its file, or the job's arguments, and nothing here reads them.
 */
import { toEpochMs } from '../format.ts';
import { replicationNotes, replicationState, retentionText, triggerText, type ReplicationConfig, type ReplicationResponse, type ReplicationRun, type ReplicationTask } from '../replication.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strings = (v: unknown): string[] => arr(v).filter((x): x is string => typeof x === 'string');

/**
 * The job that is running for a task now, or null. **TrueNAS keeps the task's last job in `job` after it finished** (state SUCCESS, FAILED or ABORTED), so only a job that is
 * still RUNNING or WAITING counts: treating a finished one as running disabled Edit, Delete, Run now, Restore and the rest for good after the first run (found 2026-12-19,
 * when Restore stayed off right after a successful run). A job with no state is taken as running, the careful way round. How the last run ended is the task's own `state`.
 */
export function toRun(raw: unknown): ReplicationRun | null {
	const j = obj(raw);
	if (!Object.keys(j).length) return null;
	const state = text(j.state) ?? 'RUNNING';
	if (state !== 'RUNNING' && state !== 'WAITING') return null;
	const progress = obj(j.progress);
	return { state, percent: num(progress.percent), description: text(progress.description), startedAt: toEpochMs(j.time_started) };
}

export function toTask(raw: unknown): ReplicationTask | null {
	const r = obj(raw);
	const id = num(r.id);
	const name = text(r.name);
	if (id === null || !name) return null;
	const ssh = obj(r.ssh_credentials);
	const attrs = obj(ssh.attributes);
	const transport = text(r.transport) ?? 'SSH';
	const direction = r.direction === 'PULL' ? 'PULL' : 'PUSH';
	const snapshotTasks = arr(r.periodic_snapshot_tasks).flatMap((p) => {
		const o = obj(p);
		const pid = num(o.id);
		return pid === null ? [] : [{ id: pid, dataset: text(o.dataset) ?? '', enabled: o.enabled !== false }];
	});
	const auto = r.auto === true;
	const namingSchemas = direction === 'PULL' ? strings(r.naming_schema) : [...new Set([...strings(r.also_include_naming_schema), ...arr(r.periodic_snapshot_tasks).map((p) => text(obj(p).naming_schema)).filter((x): x is string => !!x)])];
	return {
		id,
		name,
		enabled: r.enabled !== false,
		direction,
		transport,
		peer: { credential: text(ssh.name), host: text(attrs.host), port: num(attrs.port), username: text(attrs.username) },
		sourceDatasets: strings(r.source_datasets),
		targetDataset: text(r.target_dataset) ?? '',
		recursive: r.recursive === true,
		exclude: strings(r.exclude),
		auto,
		trigger: triggerText(auto, r.schedule, snapshotTasks.length > 0),
		snapshotTasks,
		namingSchemas,
		nameRegex: text(r.name_regex),
		retention: retentionText(r.retention_policy, r.lifetime_value, r.lifetime_unit),
		retentionPolicy: text(r.retention_policy),
		lifetimeValue: num(r.lifetime_value),
		lifetimeUnit: text(r.lifetime_unit),
		cron: r.schedule && typeof r.schedule === 'object' && !Array.isArray(r.schedule) ? (r.schedule as Record<string, unknown>) : null,
		properties: r.properties === true,
		fullReplication: r.replicate === true,
		readonly: text(r.readonly) ?? 'SET',
		compression: text(r.compression),
		speedLimit: num(r.speed_limit),
		retries: num(r.retries) ?? 5,
		encrypted: r.encryption === true,
		allowFromScratch: r.allow_from_scratch === true,
		holdPending: r.hold_pending_snapshots === true,
		state: replicationState(r.state),
		run: toRun(r.job)
	};
}

export function toReplication(facts: { tasks: unknown; config: unknown; problems: string[]; now: number }): ReplicationResponse {
	const tasks = facts.tasks === null ? null : arr(facts.tasks).flatMap((raw) => {
		const t = toTask(raw);
		return t ? [t] : [];
	});
	const c = obj(facts.config);
	const config: ReplicationConfig | null = facts.config === null ? null : { maxParallel: num(c.max_parallel_replication_tasks) };
	return { tasks, config, notes: replicationNotes(tasks ?? [], facts.now), problems: facts.problems, readAt: facts.now };
}
