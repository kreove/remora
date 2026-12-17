/**
 * Run a cloud sync or rsync task now, and switch one on or off (user's request 2026-12-18: "do 1"). `POST /api/sync-tasks {action, kind, id, acceptDeletes?}`, one task per call.
 *
 * Sent: `cloudsync.sync [id]` and `rsynctask.run [id]` (jobs, no options: **never `dry_run`**) and `cloudsync.update [id, {enabled}]` / `rsynctask.update [id, {enabled}]`, **never any
 * other field of an update** (so no path, credential, schedule, mode or `delete` change), never create, delete, restore, abort or a one-time sync (a test asserts it). Roles
 * `CLOUD_SYNC_WRITE` and `SNAPSHOT_TASK_WRITE` allow all of those, so the allowlist and this file are the line.
 * Rules (`syncActionBlocked`, on a freshly read list): run only an enabled task that is not running and whose dataset is not locked; **a task that removes files at the destination
 * (cloud sync mode SYNC or MOVE, rsync with delete) runs only with `acceptDeletes`**; switch on only a task that is off, switch off only one that is on and not running.
 */
import { asObject } from './user-writes.ts';
import { InputError } from './shares.ts';
import type { SyncTask } from '../sync-tasks.ts';
import type { Actor, Writer } from './writer.ts';

export type SyncAction = 'sync-run' | 'sync-enable' | 'sync-disable';
export interface SyncActionInput {
	action: SyncAction;
	kind: 'cloud' | 'rsync';
	id: number;
	/** The person ticked that the run may delete files at the destination (or, for a move, at the source). */
	acceptDeletes: boolean;
}

const ACTIONS: readonly string[] = ['sync-run', 'sync-enable', 'sync-disable'];

export function parseSyncActionInput(raw: unknown): SyncActionInput {
	const body = asObject(raw, ['action', 'kind', 'id', 'acceptDeletes']);
	if (typeof body.action !== 'string' || !ACTIONS.includes(body.action)) throw new InputError('Unknown task action.');
	if (body.kind !== 'cloud' && body.kind !== 'rsync') throw new InputError('Say whether it is a cloud sync or an rsync task.');
	if (typeof body.id !== 'number' || !Number.isSafeInteger(body.id) || body.id < 0) throw new InputError('Pick a task.');
	if (body.acceptDeletes !== undefined && typeof body.acceptDeletes !== 'boolean') throw new InputError('The tick must be on or off.');
	return { action: body.action as SyncAction, kind: body.kind, id: body.id, acceptDeletes: body.acceptDeletes === true };
}

const running = (t: SyncTask): boolean => t.job !== null && (t.job.state === 'RUNNING' || t.job.state === 'WAITING');

/** Why the change can't be made, given the tasks of that kind as just read (null: it can). */
export function syncActionBlocked(input: SyncActionInput, tasks: readonly SyncTask[] | null): string | null {
	if (tasks === null) return 'The tasks could not be read, so Remora cannot tell what state this one is in.';
	const t = tasks.find((x) => x.id === input.id);
	if (!t) return 'That task is gone. Reload the list.';
	switch (input.action) {
		case 'sync-run':
			if (!t.enabled) return 'The task is switched off. Switch it on first.';
			if (running(t)) return 'It is running already.';
			if (t.locked) return 'Its dataset is locked. Unlock it first.';
			if (t.removesFiles && !input.acceptDeletes) return 'This task deletes files (at the destination, or at the source for a move). Tick the box to say you know, or run it in TrueNAS.';
			return null;
		case 'sync-enable':
			return t.enabled ? 'It is switched on already.' : null;
		case 'sync-disable':
			if (!t.enabled) return 'It is switched off already.';
			if (running(t)) return 'It is running: wait until it has finished, then switch it off.';
			return null;
	}
}

/** One call; the audit target names the task, never its settings. Returns the job id of a run. */
export async function runSyncAction(writer: Writer, actor: Actor, input: SyncActionInput, task: Pick<SyncTask, 'name'>): Promise<number | null> {
	const what = input.kind === 'cloud' ? 'cloud sync task' : 'rsync task';
	switch (input.action) {
		case 'sync-run': {
			const { jobId } = input.kind === 'cloud' ? await writer.run(actor, 'cloudsync.sync', [input.id], `run ${what} ${task.name}`) : await writer.run(actor, 'rsynctask.run', [input.id], `run ${what} ${task.name}`);
			return jobId ?? null;
		}
		case 'sync-enable':
		case 'sync-disable': {
			const enabled = input.action === 'sync-enable';
			const target = `switch ${enabled ? 'on' : 'off'} ${what} ${task.name}`;
			if (input.kind === 'cloud') await writer.run(actor, 'cloudsync.update', [input.id, { enabled }], target);
			else await writer.run(actor, 'rsynctask.update', [input.id, { enabled }], target);
			return null;
		}
	}
}
