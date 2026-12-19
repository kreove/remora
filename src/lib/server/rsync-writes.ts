/**
 * Creating, editing and deleting rsync tasks (user's request 2026-12-19: "Build rsync tasks"; role SNAPSHOT_TASK_WRITE, which TrueNAS also gives `rsynctask.run`; Full Admin on 27).
 * Pure rules: `lib/rsync-tasks.ts`.
 *
 * Sent, one call per request: `rsynctask.create [{path, user, mode: 'SSH', remotehost, remoteport, ssh_credentials, remotepath, direction, desc, schedule, the eight option flags, enabled,
 * validate_rpath: true}]`, `rsynctask.update [id, {only the description, schedule and flags that differ}]` and `rsynctask.delete [id]` (the task only: nothing it copied goes).
 * **Never** `extra` (free rsync arguments), `ssh_keyscan`, `quiet`, `mode: 'MODULE'`, a change of the folder, the account, the other end, the connection or the direction, nor
 * `validate_rpath: false` (a test asserts the exact shapes). Every request is checked against what the server reads just before (the folder, its dataset, the accounts, the SSH
 * connections, the task list); a part that cannot be read stops the change.
 */
import { asObject } from './user-writes.ts';
import { InputError } from './shares.ts';
import {
	createParams,
	createTarget,
	rsyncChangedFields,
	rsyncCreateProblem,
	rsyncDeleteProblem,
	rsyncEditProblem,
	updateParams,
	type RsyncCreateFacts,
	type RsyncCreateInput,
	type RsyncDirection,
	type RsyncEditInput
} from '../rsync-tasks.ts';
import { RSYNC_FLAGS, type RsyncFlags, type SyncTask } from '../sync-tasks.ts';
import type { TaskSchedule } from '../snapshots.ts';
import type { Actor, Writer } from './writer.ts';

const text = (v: unknown, what: string): string => {
	if (typeof v !== 'string') throw new InputError(`${what} must be text.`);
	return v;
};
const bool = (v: unknown, what: string): boolean => {
	if (typeof v !== 'boolean') throw new InputError(`${what} must be true or false.`);
	return v;
};
const int = (v: unknown, what: string): number => {
	if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new InputError(`${what} must be a whole number.`);
	return v;
};

function parseSchedule(raw: unknown): TaskSchedule {
	const o = asObject(raw, ['minute', 'hour', 'dom', 'month', 'dow', 'begin', 'end']);
	const s: Record<string, string> = { begin: '00:00', end: '23:59' };
	for (const k of ['minute', 'hour', 'dom', 'month', 'dow']) s[k] = text(o[k], `The schedule's ${k}`);
	for (const k of ['begin', 'end']) if (o[k] !== undefined) s[k] = text(o[k], `The schedule's ${k}`);
	return s as unknown as TaskSchedule;
}

function parseFlags(raw: unknown, whole: boolean): Partial<RsyncFlags> {
	const o = asObject(raw, RSYNC_FLAGS);
	const out: Partial<RsyncFlags> = {};
	for (const f of RSYNC_FLAGS) {
		if (o[f] === undefined) {
			if (whole) throw new InputError(`The option ${f} must be on or off.`);
			continue;
		}
		out[f] = bool(o[f], `The option ${f}`);
	}
	return out;
}

const id = (v: unknown): number => {
	if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new InputError('Pick an rsync task.');
	return v;
};

const CREATE_KEYS = ['path', 'user', 'remoteHost', 'remotePort', 'connectionId', 'remotePath', 'direction', 'desc', 'schedule', 'flags', 'enabled', 'acceptDeletes'];

/** Every key of a new task, none missing; every other key is refused. */
export function parseRsyncCreateInput(raw: unknown): RsyncCreateInput {
	const b = asObject(raw, CREATE_KEYS);
	if (b.direction !== 'PUSH' && b.direction !== 'PULL') throw new InputError('Say whether the task sends (PUSH) or fetches (PULL).');
	return {
		path: text(b.path, 'The folder'),
		user: text(b.user, 'The account'),
		remoteHost: text(b.remoteHost, 'The other host'),
		remotePort: int(b.remotePort, 'The port'),
		connectionId: int(b.connectionId, 'The SSH connection'),
		remotePath: text(b.remotePath, 'The remote path'),
		direction: b.direction as RsyncDirection,
		desc: b.desc === undefined ? '' : text(b.desc, 'The description'),
		schedule: parseSchedule(b.schedule),
		flags: parseFlags(b.flags, true) as RsyncFlags,
		enabled: bool(b.enabled, 'Enabled'),
		acceptDeletes: b.acceptDeletes === undefined ? false : bool(b.acceptDeletes, 'acceptDeletes')
	};
}

const EDIT_KEYS = ['id', 'desc', 'schedule', 'flags', 'acceptDeletes'];

/** The task's id and any of the editable fields; every other key (path, user, host, connection, direction, extra…) is refused. */
export function parseRsyncEditInput(raw: unknown): RsyncEditInput {
	const b = asObject(raw, EDIT_KEYS);
	const i: RsyncEditInput = { id: id(b.id) };
	if (b.desc !== undefined) i.desc = text(b.desc, 'The description');
	if (b.schedule !== undefined) i.schedule = parseSchedule(b.schedule);
	if (b.flags !== undefined) i.flags = parseFlags(b.flags, false);
	if (b.acceptDeletes !== undefined) i.acceptDeletes = bool(b.acceptDeletes, 'acceptDeletes');
	return i;
}

export interface RsyncDeleteInput {
	id: number;
	confirm: string;
}

export function parseRsyncDeleteInput(raw: unknown): RsyncDeleteInput {
	const b = asObject(raw, ['id', 'confirm']);
	return { id: id(b.id), confirm: b.confirm === undefined ? '' : text(b.confirm, 'The typed name') };
}

const running = (t: SyncTask): boolean => t.job !== null && (t.job.state === 'RUNNING' || t.job.state === 'WAITING');

/** Why a new task can't be made, given what the server read (null: it can). */
export function rsyncCreateBlocked(input: RsyncCreateInput, facts: RsyncCreateFacts): string | null {
	return rsyncCreateProblem(input, facts);
}

export function rsyncEditBlocked(input: RsyncEditInput, tasks: readonly SyncTask[] | null): string | null {
	if (tasks === null) return 'The rsync tasks could not be read, so Remora cannot tell what state this one is in.';
	const t = tasks.find((x) => x.id === input.id);
	if (!t) return 'That task is gone. Reload the list.';
	if (running(t)) return 'It is running: wait until it has finished, then change it.';
	return rsyncEditProblem(input, t);
}

export function rsyncDeleteBlocked(input: RsyncDeleteInput, tasks: readonly SyncTask[] | null): string | null {
	if (tasks === null) return 'The rsync tasks could not be read, so Remora cannot tell what state this one is in.';
	const t = tasks.find((x) => x.id === input.id);
	if (!t) return 'That task is gone. Reload the list.';
	return rsyncDeleteProblem(t, input.confirm);
}

/** `rsynctask.create`; returns the new task's id when TrueNAS says it. */
export async function runRsyncCreate(writer: Writer, actor: Actor, input: RsyncCreateInput): Promise<number | null> {
	const { result } = await writer.run(actor, 'rsynctask.create', [createParams(input)], createTarget(input));
	const made = (result as { id?: unknown } | null | undefined)?.id;
	return typeof made === 'number' ? made : null;
}

/** One `rsynctask.update` with only what changes; the audit target names the fields, never their values. */
export async function runRsyncEdit(writer: Writer, actor: Actor, input: RsyncEditInput, task: SyncTask): Promise<string[]> {
	const fields = rsyncChangedFields(input, task);
	await writer.run(actor, 'rsynctask.update', [task.id, updateParams(input, task)], `change rsync task ${task.name} (${fields.join(', ')})`);
	return fields;
}

/** `rsynctask.delete [id]`: the task only. */
export async function runRsyncDelete(writer: Writer, actor: Actor, task: SyncTask): Promise<void> {
	await writer.run(actor, 'rsynctask.delete', [task.id], `delete rsync task ${task.name}`);
}
