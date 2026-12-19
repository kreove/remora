/**
 * Restoring from a push replication task (user's request 2026-12-19: "replication pull and restore"; role REPLICATION_TASK_WRITE, no new role).
 *
 * `POST /api/replication/restore {id, name, targetDataset, runNow}` sends `replication.restore [id, {name, target_dataset}]` and nothing else: TrueNAS then makes a PULL task
 * over the same SSH connection that copies what the push sent back into `target_dataset` here, and Remora (when asked) starts it once with `replication.run [newId]`. **Only
 * into a new dataset** (`lib/replication-restore.ts`: it must not exist, its parent must be an ordinary unlocked filesystem), only from a single-source SSH push that is not
 * encrypted and not running, all checked against a freshly read task list and fresh dataset reads (an unreadable list stops it). Never `allow_from_scratch`, never into an
 * existing dataset, never `run_onetime`. The restored task stays in the list: it is manual and can be run again or deleted.
 */
import { asObject } from './user-writes.ts';
import { InputError } from './shares.ts';
import { restoreProblem, type RestoreInput, type RestoreTargetFacts } from '../replication-restore.ts';
import type { ReplicationTask } from '../replication.ts';
import type { Actor, Writer } from './writer.ts';

const KEYS = ['id', 'name', 'targetDataset', 'runNow'];

/** The task's id, the new task's name, the new dataset and whether to start it; every other key is refused. */
export function parseRestoreInput(raw: unknown): RestoreInput {
	const b = asObject(raw, KEYS);
	if (typeof b.id !== 'number' || !Number.isSafeInteger(b.id) || b.id < 0) throw new InputError('Pick a replication task.');
	if (typeof b.name !== 'string') throw new InputError('Give the restore task a name.');
	if (typeof b.targetDataset !== 'string') throw new InputError('Name the new dataset to restore into.');
	if (typeof b.runNow !== 'boolean') throw new InputError('Run now must be true or false.');
	return { id: b.id, name: b.name.trim(), targetDataset: b.targetDataset.trim(), runNow: b.runNow };
}

/** Why the restore can't be made, given the tasks as just read and the target as just read (null: it can). */
export function replicationRestoreBlocked(input: RestoreInput, tasks: readonly ReplicationTask[] | null, facts: RestoreTargetFacts | null): string | null {
	if (tasks === null) return 'The replication tasks could not be read, so Remora cannot tell what state this one is in.';
	const t = tasks.find((x) => x.id === input.id);
	if (!t) return 'That replication task is gone. Reload the list.';
	return restoreProblem(
		t,
		input,
		tasks.map((x) => x.name),
		facts
	);
}

export interface RestoreResult {
	/** The restore task TrueNAS made, when it said which. */
	taskId: number | null;
	/** The job of the run, when one was started. */
	jobId: number | null;
	/** Something that went wrong after the restore task existed (the run could not be started), in a sentence; the task itself is fine. */
	warning: string | null;
}

/** `replication.restore`, then (optionally) one run of the task it made. The audit targets name the task and the dataset, never any setting. */
export async function runReplicationRestore(writer: Writer, actor: Actor, task: ReplicationTask, input: RestoreInput): Promise<RestoreResult> {
	const { result } = await writer.run(
		actor,
		'replication.restore',
		[task.id, { name: input.name, target_dataset: input.targetDataset }],
		`restore from replication task ${task.name} into ${input.targetDataset} (as task ${input.name})`
	);
	const made = result as { id?: unknown; enabled?: unknown } | null;
	const taskId = typeof made?.id === 'number' ? made.id : null;
	if (!input.runNow) return { taskId, jobId: null, warning: null };
	if (taskId === null) return { taskId, jobId: null, warning: 'TrueNAS made the restore task but did not say which one, so Remora did not start it. Run it from the list.' };
	if (made?.enabled === false) return { taskId, jobId: null, warning: 'The restore task was made switched off. Switch it on in the list, then run it.' };
	try {
		const run = await writer.run(actor, 'replication.run', [taskId], `run replication task ${input.name}`);
		return { taskId, jobId: run.jobId ?? null, warning: null };
	} catch (err) {
		return { taskId, jobId: null, warning: `The restore task was made, but the run could not be started: ${(err as Error).message} Run it from the list.` };
	}
}
