/**
 * Run a replication task now, and switch one on or off (user's OK 2026-12-16: "yes, build it", after the replicate-to-another-server test showed a hand-made snapshot
 * waits for the next scheduled run). `POST /api/replication {action: replication-run | replication-enable | replication-disable, id}`, one task per call.
 *
 * `replication.run [id]` (a job) and `replication.update [id, {enabled}]` are all that is sent: **never any other field of `replication.update`** (so no source, target,
 * retention, `allow_from_scratch` or encryption change), never `run_onetime`, `delete` or `restore` (a test asserts it). Role `REPLICATION_TASK_WRITE` also allows
 * all of those, so the allowlist and this file are the line.
 */
import { asObject } from './user-writes.ts';
import { InputError } from './shares.ts';
import type { ReplicationTask } from '../replication.ts';
import type { Actor, Writer } from './writer.ts';

export type ReplicationAction = 'replication-run' | 'replication-enable' | 'replication-disable';
export interface ReplicationActionInput {
	action: ReplicationAction;
	id: number;
}

const ACTIONS: readonly string[] = ['replication-run', 'replication-enable', 'replication-disable'];

/** An action and the task's id; nothing else. */
export function parseReplicationActionInput(raw: unknown): ReplicationActionInput {
	const body = asObject(raw, ['action', 'id']);
	if (typeof body.action !== 'string' || !ACTIONS.includes(body.action)) throw new InputError('Unknown replication action.');
	if (typeof body.id !== 'number' || !Number.isSafeInteger(body.id) || body.id < 0) throw new InputError('Pick a replication task.');
	return { action: body.action as ReplicationAction, id: body.id };
}

const running = (t: ReplicationTask): boolean => t.run !== null || t.state.state === 'RUNNING';

/** Why the change can't be made, given the tasks as just read (null: it can). */
export function replicationActionBlocked(input: ReplicationActionInput, tasks: readonly ReplicationTask[] | null): string | null {
	if (tasks === null) return 'The replication tasks could not be read, so Remora cannot tell what state this one is in.';
	const t = tasks.find((x) => x.id === input.id);
	if (!t) return 'That replication task is gone. Reload the list.';
	switch (input.action) {
		case 'replication-run':
			if (!t.enabled) return 'The task is switched off. Switch it on first.';
			if (running(t)) return 'It is running already.';
			if (t.allowFromScratch) return 'This task may start over from scratch (destroying what is on the target), so Remora does not start it. Run it in TrueNAS if that is what you want.';
			return null;
		case 'replication-enable':
			return t.enabled ? 'It is switched on already.' : null;
		case 'replication-disable':
			if (!t.enabled) return 'It is switched off already.';
			if (running(t)) return 'It is running: wait until it has finished, then switch it off.';
			return null;
	}
}

/** One call; the audit target names the task, never its settings. Returns the job id of a run. */
export async function runReplicationAction(writer: Writer, actor: Actor, input: ReplicationActionInput, task: Pick<ReplicationTask, 'name'>): Promise<number | null> {
	switch (input.action) {
		case 'replication-run': {
			const { jobId } = await writer.run(actor, 'replication.run', [input.id], `run replication task ${task.name}`);
			return jobId ?? null;
		}
		case 'replication-enable':
			await writer.run(actor, 'replication.update', [input.id, { enabled: true }], `switch on replication task ${task.name}`);
			return null;
		case 'replication-disable':
			await writer.run(actor, 'replication.update', [input.id, { enabled: false }], `switch off replication task ${task.name}`);
			return null;
	}
}

