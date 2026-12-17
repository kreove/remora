/**
 * Editing and deleting a replication task (user's request 2026-12-17; role REPLICATION_TASK_WRITE, which also allows creating, restoring and running once: none of that
 * is listed, and `replication.update` is only ever sent with the fields `lib/replication-edit.ts` knows).
 *
 * `POST /api/replication/edit` sends `replication.update [id, {only the fields that change}]` and `POST /api/replication/delete` sends `replication.delete [id]`
 * and nothing else: deleting a task removes no snapshot, no dataset and not the SSH connection. Both are checked against a freshly read task list (an unreadable list
 * stops the change) and refused while the task runs.
 */
import { asObject } from './user-writes.ts';
import { InputError } from './shares.ts';
import { changedFields, COMPRESSIONS, deleteProblem, editProblem, READONLY_MODES, RETENTION_POLICIES, updateParams, type Compression, type ReadonlyMode, type Retention, type ReplicationEditInput } from '../replication-edit.ts';
import type { ReplicationTask } from '../replication.ts';
import type { TaskSchedule } from '../snapshots.ts';
import { LIFETIME_UNITS, type LifetimeUnit } from '../snapshots.ts';
import type { Actor, Writer } from './writer.ts';

const bool = (v: unknown, what: string): boolean => {
	if (typeof v !== 'boolean') throw new InputError(`${what} must be true or false.`);
	return v;
};
const id = (v: unknown): number => {
	if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new InputError('Pick a replication task.');
	return v;
};

function parseSchedule(raw: unknown): TaskSchedule {
	const o = asObject(raw, ['minute', 'hour', 'dom', 'month', 'dow', 'begin', 'end']);
	const s: Record<string, string> = {};
	for (const k of ['minute', 'hour', 'dom', 'month', 'dow', 'begin', 'end']) {
		if (typeof o[k] !== 'string') throw new InputError(`The schedule needs ${k} as text.`);
		s[k] = o[k] as string;
	}
	return s as unknown as TaskSchedule;
}

function parseRetention(raw: unknown): Retention {
	const o = asObject(raw, ['policy', 'value', 'unit']);
	if (typeof o.policy !== 'string' || !(RETENTION_POLICIES as readonly string[]).includes(o.policy)) throw new InputError('Pick how old snapshots are treated on the target.');
	const r: Retention = { policy: o.policy as Retention['policy'] };
	if (o.value !== undefined) {
		if (typeof o.value !== 'number') throw new InputError('The lifetime must be a number.');
		r.value = o.value;
	}
	if (o.unit !== undefined) {
		if (typeof o.unit !== 'string' || !(LIFETIME_UNITS as readonly string[]).includes(o.unit)) throw new InputError('Pick a unit for the lifetime.');
		r.unit = o.unit as LifetimeUnit;
	}
	return r;
}

const KEYS = ['id', 'name', 'auto', 'schedule', 'retention', 'readonly', 'compression', 'speedLimit', 'retries', 'holdPending', 'acceptRetention'];

/** The task's id and any of the editable fields; every other key is refused. */
export function parseReplicationEditInput(raw: unknown): ReplicationEditInput {
	const body = asObject(raw, KEYS);
	const input: ReplicationEditInput = { id: id(body.id) };
	if (body.name !== undefined) {
		if (typeof body.name !== 'string') throw new InputError('The name must be text.');
		input.name = body.name;
	}
	if (body.auto !== undefined) input.auto = bool(body.auto, 'Automatic');
	if (body.schedule !== undefined) input.schedule = parseSchedule(body.schedule);
	if (body.retention !== undefined) input.retention = parseRetention(body.retention);
	if (body.readonly !== undefined) {
		if (typeof body.readonly !== 'string' || !(READONLY_MODES as readonly string[]).includes(body.readonly)) throw new InputError('Read-only must be SET, REQUIRE or IGNORE.');
		input.readonly = body.readonly as ReadonlyMode;
	}
	if (body.compression !== undefined) {
		if (body.compression !== null && (typeof body.compression !== 'string' || !(COMPRESSIONS as readonly string[]).includes(body.compression))) throw new InputError('Pick LZ4, PIGZ or PLZIP, or no compression.');
		input.compression = body.compression as Compression | null;
	}
	if (body.speedLimit !== undefined) {
		if (body.speedLimit !== null && typeof body.speedLimit !== 'number') throw new InputError('The speed limit must be a number or empty.');
		input.speedLimit = body.speedLimit as number | null;
	}
	if (body.retries !== undefined) {
		if (typeof body.retries !== 'number') throw new InputError('Retries must be a number.');
		input.retries = body.retries;
	}
	if (body.holdPending !== undefined) input.holdPending = bool(body.holdPending, 'Hold pending snapshots');
	if (body.acceptRetention !== undefined) input.acceptRetention = bool(body.acceptRetention, 'acceptRetention');
	return input;
}

export interface ReplicationDeleteInput {
	id: number;
	confirm: string;
}

/** The task's id and its name typed again; nothing else. */
export function parseReplicationDeleteInput(raw: unknown): ReplicationDeleteInput {
	const body = asObject(raw, ['id', 'confirm']);
	if (body.confirm !== undefined && typeof body.confirm !== 'string') throw new InputError('The typed name must be text.');
	return { id: id(body.id), confirm: (body.confirm as string | undefined) ?? '' };
}

const running = (t: ReplicationTask): boolean => t.run !== null || t.state.state === 'RUNNING';

/** Why the edit can't be made, given the tasks as just read (null: it can). */
export function replicationEditBlocked(input: ReplicationEditInput, tasks: readonly ReplicationTask[] | null): string | null {
	if (tasks === null) return 'The replication tasks could not be read, so Remora cannot tell what state this one is in.';
	const t = tasks.find((x) => x.id === input.id);
	if (!t) return 'That replication task is gone. Reload the list.';
	if (running(t)) return 'It is running: wait until it has finished, then change it.';
	return editProblem(input, t, tasks.filter((x) => x.id !== t.id).map((x) => x.name));
}

export function replicationDeleteBlocked(input: ReplicationDeleteInput, tasks: readonly ReplicationTask[] | null): string | null {
	if (tasks === null) return 'The replication tasks could not be read, so Remora cannot tell what state this one is in.';
	const t = tasks.find((x) => x.id === input.id);
	if (!t) return 'That replication task is gone. Reload the list.';
	return deleteProblem(t, input.confirm);
}

/** One `replication.update` with only what changes; the audit target names the fields, never their values. */
export async function runReplicationEdit(writer: Writer, actor: Actor, input: ReplicationEditInput, task: ReplicationTask): Promise<string[]> {
	const fields = changedFields(input, task);
	await writer.run(actor, 'replication.update', [task.id, updateParams(input, task)], `change replication task ${task.name} (${fields.join(', ')})`);
	return fields;
}

/** `replication.delete [id]`: the task only. */
export async function runReplicationDelete(writer: Writer, actor: Actor, task: ReplicationTask): Promise<void> {
	await writer.run(actor, 'replication.delete', [task.id], `delete replication task ${task.name}`);
}
