/**
 * Editing and deleting a replication task (user's request 2026-12-17): the rules the form and the server share. Pure, nothing here talks to TrueNAS.
 *
 * What can change: the name, how it is triggered (by hand, after the periodic snapshot tasks it is bound to, or on a schedule when none is bound), how old snapshots are
 * treated on the target, the target's read-only property, compression and speed limit of the SSH stream, retries and holding of pending snapshots. **What never changes
 * here: the sources, the target, the direction, the transport and SSH connection, the snapshot tasks it is bound to, the naming schemas, `allow_from_scratch`, encryption,
 * properties and exclusions**: make a new task for a different route.
 */
import { scheduleProblem, toTaskSchedule, type LifetimeUnit, LIFETIME_UNITS, MAX_LIFETIME_VALUE, type TaskSchedule } from './snapshots.ts';
import type { ReplicationTask } from './replication.ts';

export type RetentionPolicy = 'SOURCE' | 'NONE' | 'CUSTOM';
export type ReadonlyMode = 'SET' | 'REQUIRE' | 'IGNORE';
export type Compression = 'LZ4' | 'PIGZ' | 'PLZIP';

export const RETENTION_POLICIES: readonly RetentionPolicy[] = ['SOURCE', 'NONE', 'CUSTOM'];
export const READONLY_MODES: readonly ReadonlyMode[] = ['SET', 'REQUIRE', 'IGNORE'];
export const COMPRESSIONS: readonly Compression[] = ['LZ4', 'PIGZ', 'PLZIP'];
export const MAX_NAME = 100;
export const MAX_RETRIES = 100;
/** A speed limit is bytes per second; the form asks in MiB/s. */
export const MAX_SPEED_LIMIT = 2 ** 40;

export interface Retention {
	policy: RetentionPolicy;
	/** Only for CUSTOM. */
	value?: number;
	unit?: LifetimeUnit;
}

/** Only what changes: every key is optional, an absent key is left alone. */
export interface ReplicationEditInput {
	id: number;
	name?: string;
	auto?: boolean;
	/** A schedule (only for a task with no bound snapshot task, and then only if it ends up automatic). */
	schedule?: TaskSchedule;
	retention?: Retention;
	readonly?: ReadonlyMode;
	/** null removes compression. */
	compression?: Compression | null;
	/** Bytes per second; null removes the limit. */
	speedLimit?: number | null;
	retries?: number;
	holdPending?: boolean;
	/** The new retention may remove snapshots from the target at the next run, and the person says that is fine. */
	acceptRetention?: boolean;
}

const HOURS: Record<LifetimeUnit, number> = { HOUR: 1, DAY: 24, WEEK: 168, MONTH: 720, YEAR: 8760 };

/** True if `name` has a control character. */
export const hasControl = (s: string): boolean => [...s].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);

/** The task's retention as the form edits it. */
export function retentionOf(t: Pick<ReplicationTask, 'retentionPolicy' | 'lifetimeValue' | 'lifetimeUnit'>): Retention {
	if (t.retentionPolicy === 'CUSTOM') return { policy: 'CUSTOM', value: t.lifetimeValue ?? 2, unit: (LIFETIME_UNITS as readonly string[]).includes(t.lifetimeUnit ?? '') ? (t.lifetimeUnit as LifetimeUnit) : 'WEEK' };
	return { policy: t.retentionPolicy === 'NONE' ? 'NONE' : 'SOURCE' };
}

export function sameRetention(a: Retention, b: Retention): boolean {
	if (a.policy !== b.policy) return false;
	return a.policy !== 'CUSTOM' || (a.value === b.value && a.unit === b.unit);
}

/** Why a retention is not valid, or null. */
export function retentionProblem(r: Retention): string | null {
	if (!RETENTION_POLICIES.includes(r.policy)) return 'Pick how old snapshots are treated on the target.';
	if (r.policy !== 'CUSTOM') return r.value !== undefined || r.unit !== undefined ? 'A lifetime goes only with "keep for…".' : null;
	if (typeof r.value !== 'number' || !Number.isInteger(r.value) || r.value < 1 || r.value > MAX_LIFETIME_VALUE) return `The lifetime is a whole number from 1 to ${MAX_LIFETIME_VALUE}.`;
	if (!r.unit || !LIFETIME_UNITS.includes(r.unit)) return 'Pick a unit for the lifetime.';
	return null;
}

/**
 * Whether switching to `next` can make TrueNAS remove snapshots from the target at the next run: "same as the source" prunes whatever the source no longer has, and a
 * custom lifetime prunes what is older than it. "Keep all" never does, and a longer custom lifetime than before does not either.
 */
export function retentionMayRemove(current: Retention, next: Retention): boolean {
	if (sameRetention(current, next) || next.policy === 'NONE') return false;
	if (next.policy === 'SOURCE') return true;
	if (current.policy === 'NONE') return true;
	if (current.policy === 'SOURCE') return true;
	return HOURS[next.unit!] * next.value! < HOURS[current.unit!] * (current.value ?? 0);
}

/** A plain description of the retention for the form and the audit-free messages. */
export function retentionLabel(r: Retention): string {
	return r.policy === 'SOURCE' ? 'same as the source' : r.policy === 'NONE' ? 'keep everything' : `keep for ${r.value} ${r.unit!.toLowerCase()}${r.value === 1 ? '' : 's'}`;
}

export const hasBoundSnapshotTasks = (t: Pick<ReplicationTask, 'snapshotTasks'>): boolean => t.snapshotTasks.length > 0;

/** Whether the task's schedule in its own words differs from `s` (all seven fields). */
export function sameSchedule(a: TaskSchedule | null, b: TaskSchedule | null): boolean {
	if (!a || !b) return a === b;
	return a.minute === b.minute && a.hour === b.hour && a.dom === b.dom && a.month === b.month && a.dow === b.dow && a.begin === b.begin && a.end === b.end;
}

/** The task's own schedule, filled in; null when it has none. */
export const scheduleOf = (t: Pick<ReplicationTask, 'cron'>): TaskSchedule | null => (t.cron ? toTaskSchedule(t.cron) : null);

/** What is left after dropping everything that already is what was asked: the fields that really change. */
export function changedFields(input: ReplicationEditInput, t: ReplicationTask): string[] {
	const out: string[] = [];
	if (input.name !== undefined && input.name.trim() !== t.name) out.push('name');
	const bound = hasBoundSnapshotTasks(t);
	if (input.auto !== undefined && input.auto !== t.auto) out.push('trigger');
	else if (input.schedule !== undefined && !bound && !sameSchedule(input.schedule, scheduleOf(t))) out.push('schedule');
	if (input.retention && !sameRetention(input.retention, retentionOf(t))) out.push('retention');
	if (input.readonly !== undefined && input.readonly !== t.readonly) out.push('read-only');
	if (input.compression !== undefined && input.compression !== t.compression) out.push('compression');
	if (input.speedLimit !== undefined && input.speedLimit !== t.speedLimit) out.push('speed limit');
	if (input.retries !== undefined && input.retries !== t.retries) out.push('retries');
	if (input.holdPending !== undefined && input.holdPending !== t.holdPending) out.push('hold pending snapshots');
	return out;
}

/** Why the change can't be made to this task (given the other tasks' names), or null. Does not look at whether the task is running. */
export function editProblem(input: ReplicationEditInput, t: ReplicationTask, others: readonly string[]): string | null {
	if (input.name !== undefined) {
		const name = input.name.trim();
		if (!name) return 'Give the task a name.';
		if (name.length > MAX_NAME) return `The name can be at most ${MAX_NAME} characters.`;
		if (hasControl(name)) return 'The name can not hold control characters.';
		if (name !== t.name && others.some((o) => o.toLowerCase() === name.toLowerCase())) return `A replication task called ${name} exists already.`;
	}
	const bound = hasBoundSnapshotTasks(t);
	const auto = input.auto ?? t.auto;
	if (input.schedule !== undefined) {
		if (bound) return 'This task runs after its periodic snapshot tasks, so it has no schedule of its own.';
		if (!auto) return 'A schedule goes with an automatic task: switch automatic runs on, or leave the schedule out.';
		const p = scheduleProblem(input.schedule);
		if (p) return p;
	}
	if (auto && !bound && !input.schedule && !scheduleOf(t)) return 'An automatic task with no snapshot tasks needs a schedule.';
	if (input.retention) {
		const p = retentionProblem(input.retention);
		if (p) return p;
		if (retentionMayRemove(retentionOf(t), input.retention) && input.acceptRetention !== true) return 'This retention can remove snapshots from the target at the next run. Tick the box to accept that.';
	}
	if (input.readonly !== undefined && !READONLY_MODES.includes(input.readonly)) return 'Read-only must be SET, REQUIRE or IGNORE.';
	if (input.compression !== undefined && input.compression !== null && !COMPRESSIONS.includes(input.compression)) return 'Pick LZ4, PIGZ or PLZIP, or no compression.';
	if ((input.compression !== undefined && input.compression !== null) || (input.speedLimit !== undefined && input.speedLimit !== null)) {
		if (t.transport !== 'SSH') return 'Compression and a speed limit only work for tasks that send over SSH.';
	}
	if (input.speedLimit !== undefined && input.speedLimit !== null && (!Number.isInteger(input.speedLimit) || input.speedLimit < 1 || input.speedLimit > MAX_SPEED_LIMIT)) return 'The speed limit is a positive number of bytes per second.';
	if (input.retries !== undefined && (!Number.isInteger(input.retries) || input.retries < 1 || input.retries > MAX_RETRIES)) return `Retries is a whole number from 1 to ${MAX_RETRIES}.`;
	if (changedFields(input, t).length === 0) return 'Nothing to change.';
	return null;
}

/** The TrueNAS fields for exactly the changes: nothing that already holds is sent. */
export function updateParams(input: ReplicationEditInput, t: ReplicationTask): Record<string, unknown> {
	const p: Record<string, unknown> = {};
	const bound = hasBoundSnapshotTasks(t);
	if (input.name !== undefined && input.name.trim() !== t.name) p.name = input.name.trim();
	const auto = input.auto ?? t.auto;
	if (input.auto !== undefined && input.auto !== t.auto) p.auto = input.auto;
	if (!bound) {
		if (auto) {
			if (input.schedule !== undefined && (input.auto === true && !t.auto ? true : !sameSchedule(input.schedule, scheduleOf(t)))) p.schedule = { ...input.schedule };
		} else if (input.auto === false && t.cron) p.schedule = null;
	}
	if (input.retention && !sameRetention(input.retention, retentionOf(t))) {
		p.retention_policy = input.retention.policy;
		if (input.retention.policy === 'CUSTOM') {
			p.lifetime_value = input.retention.value;
			p.lifetime_unit = input.retention.unit;
		} else {
			p.lifetime_value = null;
			p.lifetime_unit = null;
		}
	}
	if (input.readonly !== undefined && input.readonly !== t.readonly) p.readonly = input.readonly;
	if (input.compression !== undefined && input.compression !== t.compression) p.compression = input.compression;
	if (input.speedLimit !== undefined && input.speedLimit !== t.speedLimit) p.speed_limit = input.speedLimit;
	if (input.retries !== undefined && input.retries !== t.retries) p.retries = input.retries;
	if (input.holdPending !== undefined && input.holdPending !== t.holdPending) p.hold_pending_snapshots = input.holdPending;
	return p;
}

/** Why a delete can't be made, or null (the task must not be running; the name is typed again). */
export function deleteProblem(t: ReplicationTask, confirm: string): string | null {
	if (t.run !== null || t.state.state === 'RUNNING') return 'It is running: wait until it has finished, then delete it.';
	if (confirm.trim() !== t.name) return `Type the task's name (${t.name}) to confirm.`;
	return null;
}
