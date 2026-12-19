/**
 * Restoring from a replication task (user's request 2026-12-19: "replication pull and restore"): the rules the dialog and the server share. Pure.
 *
 * TrueNAS's `replication.restore [id, {name, target_dataset}]` makes "the opposite" of a task: for a PUSH task it creates a PULL task that copies what the push sent
 * (the original target on the other server) back into `target_dataset` on this server. Remora offers it only for the safe case: **always into a new dataset that does
 * not exist yet** (so nothing already here is overwritten, and no "start over from scratch" is ever used), only for a push over SSH from one source dataset, and not for an
 * encrypted task (the key would have to be handled). The restored task is made to be run by hand: Remora can start it once, and it can be deleted afterwards.
 */
import { hasControl, MAX_NAME } from './replication-edit.ts';
import { parentOf, targetNameProblem } from './replicate.ts';
import type { ReplicationTask } from './replication.ts';

/** What the form sends: a name for the new task and the new dataset to restore into. */
export interface RestoreInput {
	id: number;
	name: string;
	targetDataset: string;
	/** Start the restore at once (the new task is run by hand, once). */
	runNow: boolean;
}

/** What Remora reads about the target on this server. */
export interface RestoreTargetFacts {
	/** The parent dataset exists and is an ordinary unlocked filesystem. */
	parentUsable: boolean;
	/** The dataset to restore into exists already. */
	targetExists: boolean;
}

/** A name for the restored task. */
export const defaultRestoreName = (t: Pick<ReplicationTask, 'name'>): string => `Restore of ${t.name}`.slice(0, MAX_NAME);

/** A suggested new dataset next to the original source: `tank/data` becomes `tank/data-restored`. */
export function defaultRestoreTarget(t: Pick<ReplicationTask, 'sourceDatasets'>): string {
	const s = t.sourceDatasets[0] ?? '';
	return s.includes('/') ? `${s}-restored` : '';
}

/** Why this task cannot be restored from here, or null. */
export function restoreSourceProblem(t: ReplicationTask): string | null {
	if (t.direction !== 'PUSH') return 'Only a task that sends data can be restored from. This one receives it.';
	if (t.transport !== 'SSH') return 'Only a push over SSH can be restored from here. Restore it in TrueNAS.';
	if (t.sourceDatasets.length !== 1) return 'This task sends several datasets. Restore it in TrueNAS, where each can be chosen.';
	if (t.encrypted) return 'This task encrypts the data on the target. Remora does not restore encrypted data (the key would have to go with it): restore it in TrueNAS.';
	if (t.run !== null || t.state.state === 'RUNNING') return 'It is running: wait until it has finished.';
	return null;
}

/** Why the new task's name can't be used (given the other tasks' names), or null. */
export function restoreNameProblem(name: string, others: readonly string[]): string | null {
	const n = name.trim();
	if (!n) return 'Give the restore task a name.';
	if (n.length > MAX_NAME) return `The name can be at most ${MAX_NAME} characters.`;
	if (hasControl(n)) return 'The name can not hold control characters.';
	if (others.some((o) => o.toLowerCase() === n.toLowerCase())) return `A replication task called ${n} exists already.`;
	return null;
}

/** Why the data can't be restored into this dataset, or null (`facts` is null while it has not been read: only the name is judged then). */
export function restoreTargetProblem(targetDataset: string, facts: RestoreTargetFacts | null): string | null {
	const problem = targetNameProblem(targetDataset);
	if (problem) return problem;
	if (!facts) return null;
	if (facts.targetExists) return `${targetDataset} exists already on this server. Pick a name that does not: restoring into data that is already there would overwrite it, which Remora never does.`;
	if (!facts.parentUsable) return `${parentOf(targetDataset)} does not exist on this server, or cannot hold a new dataset.`;
	return null;
}

/** Everything the server checks before it asks TrueNAS: the task, the name and the target. First problem wins. */
export function restoreProblem(t: ReplicationTask, input: RestoreInput, otherNames: readonly string[], facts: RestoreTargetFacts | null): string | null {
	return restoreSourceProblem(t) ?? restoreNameProblem(input.name, otherNames) ?? restoreTargetProblem(input.targetDataset.trim(), facts);
}
