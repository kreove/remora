/**
 * Holding, releasing and renaming a snapshot. `POST /api/snapshots/modify {action, name, newName?}`, one change per call.
 *
 * - **Hold** sends `pool.snapshot.hold [name, {recursive: false}]`: TrueNAS puts its `truenas` hold tag on the snapshot, and ZFS then refuses to destroy it
 *   (a periodic task's clean-up, a delete here) until the hold is released. Nothing else about the snapshot changes.
 * - **Release** sends `pool.snapshot.release [name, {recursive: false}]`, **only for a snapshot whose one hold is the `truenas` tag**. TrueNAS removes *every*
 *   hold tag, and a replication keeps its own holds on the snapshots it still needs, so a snapshot held by anything else is left alone.
 * - **Rename** sends `zfs.resource.snapshot.rename [{current_name, new_name}]` (TrueNAS 27 refuses `pool.snapshot.rename` and points here; seen on file03
 *   2026-12-15): never `recursive` (which renames the same snapshot of every dataset below). TrueNAS checks nothing itself, so Remora refuses a snapshot a periodic snapshot task made (renamed, it would
 *   stop expiring and the task would take a new one), a snapshot held by anything but `truenas` (a replication follows its snapshots by name), and a name that is
 *   taken. A replication that uses the snapshot as the starting point for its next run cannot be seen from here: the dialog says so.
 *
 * `SNAPSHOT_WRITE` allows more (update, and recursive forms): the allowlist and this file are the line.
 */
import { isProtectedDataset } from '../datasets.ts';
import type { SnapshotRow } from '../live.ts';
import { asObject } from './dataset-writes.ts';
import { InputError } from './shares.ts';
import { isDatasetName } from './snapshots.ts';
import type { Actor, Writer } from './writer.ts';

/** The hold tag TrueNAS places (and the only one Remora releases). */
export const HOLD_TAG = 'truenas';

/** ZFS snapshot names: letters, digits and _ . : - (no @, /, spaces). */
const SNAPSHOT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;

export type KeepInput = HoldInput | ReleaseInput | RenameSnapshotInput;

export interface HoldInput {
	action: 'snapshot-hold';
	/** Full name, dataset@snap. */
	name: string;
}
export interface ReleaseInput {
	action: 'snapshot-release';
	name: string;
}
export interface RenameSnapshotInput {
	action: 'snapshot-rename';
	name: string;
	/** Just the part after the @. */
	newName: string;
}

const KEYS = {
	'snapshot-hold': ['name'],
	'snapshot-release': ['name'],
	'snapshot-rename': ['name', 'newName']
} as const;

/** The snapshot name part problem, or null. Shared with the form. */
export function snapshotNameProblem(name: string): string | null {
	return SNAPSHOT_NAME.test(name) ? null : 'A snapshot name uses letters, digits and _ . : - only (no spaces, @ or /), and starts with a letter or digit.';
}

export function parseKeepInput(raw: unknown): KeepInput {
	const action = raw && typeof raw === 'object' ? (raw as { action?: unknown }).action : undefined;
	if (typeof action !== 'string' || !Object.hasOwn(KEYS, action)) throw new InputError('Unknown snapshot action.');
	const a = action as keyof typeof KEYS;
	const body = asObject(raw, ['action', ...KEYS[a]]);
	if (typeof body.name !== 'string') throw new InputError('Pick a snapshot.');
	const [dataset, snap, ...rest] = body.name.split('@');
	if (rest.length || !dataset || !snap || !isDatasetName(dataset) || !SNAPSHOT_NAME.test(snap)) throw new InputError(`Not a snapshot name: ${body.name}`);
	if (isProtectedDataset(dataset)) throw new InputError('Remora leaves system datasets alone.');
	if (a !== 'snapshot-rename') return { action: a, name: body.name };
	const newName = typeof body.newName === 'string' ? body.newName.trim() : '';
	const problem = snapshotNameProblem(newName);
	if (problem) throw new InputError(problem);
	if (newName === snap) throw new InputError('That is the name it has already.');
	return { action: a, name: body.name, newName };
}

/** The dataset of a full snapshot name. */
export const datasetOf = (name: string): string => name.split('@')[0] ?? name;

/** Why the change can't be made, given the dataset's snapshots as just read (null: it can). */
export function keepBlocked(input: KeepInput, snapshots: readonly SnapshotRow[]): string | null {
	const snap = snapshots.find((s) => s.name === input.name);
	if (!snap) return 'That snapshot is no longer there. Reload the list.';
	const others = snap.holds.filter((t) => t !== HOLD_TAG);
	switch (input.action) {
		case 'snapshot-hold':
			if (snap.holds.includes(HOLD_TAG)) return 'It is held already.';
			return null;
		case 'snapshot-release':
			if (!snap.holds.length) return 'It is not held.';
			if (others.length) return `It is held by ${others.join(', ')}${snap.holds.includes(HOLD_TAG) ? ' as well' : ''}. TrueNAS would remove every hold, including that one (a replication keeps its own), so Remora leaves it alone.`;
			return null;
		case 'snapshot-rename': {
			if (snap.taskId !== null) return `Periodic snapshot task ${snap.taskId} made it. Renamed, it would stop expiring with the task and the task would take a new one: delete it or leave it.`;
			if (others.length) return `It is held by ${others.join(', ')}. Something follows it by name (a replication does), and a rename would break that.`;
			if (snapshots.some((s) => s.name === `${datasetOf(input.name)}@${input.newName}`)) return `${input.newName} exists already.`;
			return null;
		}
	}
}

/** Sends a change that `keepBlocked` allowed, each in exactly the shape described at the top. */
export function runKeep(writer: Writer, actor: Actor, input: KeepInput) {
	switch (input.action) {
		case 'snapshot-hold':
			return writer.run(actor, 'pool.snapshot.hold', [input.name, { recursive: false }], `hold snapshot ${input.name}`);
		case 'snapshot-release':
			return writer.run(actor, 'pool.snapshot.release', [input.name, { recursive: false }], `release the hold on snapshot ${input.name}`);
		case 'snapshot-rename':
			return writer.run(actor, 'zfs.resource.snapshot.rename', [{ current_name: input.name, new_name: `${datasetOf(input.name)}@${input.newName}` }], `rename snapshot ${input.name} to ${input.newName}`);
	}
}
