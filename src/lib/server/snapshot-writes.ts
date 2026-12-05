/**
 * Creating and deleting snapshots. Create takes a snapshot of one dataset (optionally with
 * the datasets below it) under an explicit name; delete removes single snapshots by full
 * name, never recursively, and only ones Remora has just listed.
 *
 * Rollback (user's OK 2026-12-05) returns a dataset to a snapshot and destroys everything written
 * since. It is as narrow as ZFS allows: one dataset's newest snapshot only (so no newer snapshot is
 * destroyed), no children, no clones, no force, never a pool or a system dataset, and the caller
 * has to type the dataset's name. TrueNAS enforces the same limits again, because no options are sent.
 *
 * Clone (user's OK 2026-12-05) makes a new dataset from any snapshot of an ordinary, unencrypted filesystem,
 * as a child of another ordinary, unencrypted filesystem in the same pool, under a name that does not exist.
 * No properties are sent (the clone takes the snapshot's), and it is never promoted.
 */
import { isDatasetComponent, isProtectedDataset } from '../datasets.ts';
import { isDatasetName } from './snapshots.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export interface CreateSnapshotInput {
	dataset: string;
	name: string;
	recursive: boolean;
}

/** Most snapshots deleted in one request. */
export const MAX_DELETE = 50;

/** ZFS snapshot names: letters, digits and _ . : - (no @, /, spaces). */
const SNAPSHOT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;

function asObject(raw: unknown, allowed: string[]): Record<string, unknown> {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
	if (unknown.length) throw new InputError(`Not accepted here: ${unknown.join(', ')}.`);
	return body;
}

export function parseCreateSnapshotInput(raw: unknown): CreateSnapshotInput {
	const body = asObject(raw, ['dataset', 'name', 'recursive']);
	const dataset = typeof body.dataset === 'string' ? body.dataset.trim() : '';
	if (!isDatasetName(dataset)) throw new InputError('Pick a dataset.');
	const name = typeof body.name === 'string' ? body.name.trim() : '';
	if (!SNAPSHOT_NAME.test(name)) throw new InputError('Snapshot names use letters, digits and _ . : - only, and start with a letter or digit.');
	if (typeof body.recursive !== 'boolean') throw new InputError('recursive must be true or false.');
	return { dataset, name, recursive: body.recursive };
}

/** Full snapshot names (dataset@name), all of one dataset, no duplicates. */
export function parseDeleteSnapshotsInput(raw: unknown): { dataset: string; names: string[] } {
	const body = asObject(raw, ['names']);
	if (!Array.isArray(body.names) || body.names.length === 0) throw new InputError('Pick at least one snapshot.');
	if (body.names.length > MAX_DELETE) throw new InputError(`Delete at most ${MAX_DELETE} snapshots at a time.`);
	const names = body.names.map((n) => {
		if (typeof n !== 'string') throw new InputError('Snapshot names must be text.');
		const [dataset, snap, ...rest] = n.split('@');
		if (rest.length || !dataset || !snap || !isDatasetName(dataset) || !SNAPSHOT_NAME.test(snap)) throw new InputError(`Not a snapshot name: ${n}`);
		return n;
	});
	if (new Set(names).size !== names.length) throw new InputError('A snapshot is listed twice.');
	const datasets = new Set(names.map((n) => n.split('@')[0]));
	if (datasets.size !== 1) throw new InputError('Delete snapshots of one dataset at a time.');
	return { dataset: [...datasets][0]!, names };
}

/** A full snapshot name and the dataset's name typed again as confirmation; nothing else. */
export function parseRollbackInput(raw: unknown): { dataset: string; name: string } {
	const body = asObject(raw, ['name', 'confirm']);
	if (typeof body.name !== 'string') throw new InputError('Pick a snapshot.');
	const [dataset, snap, ...rest] = body.name.split('@');
	if (rest.length || !dataset || !snap || !isDatasetName(dataset) || !SNAPSHOT_NAME.test(snap)) throw new InputError(`Not a snapshot name: ${body.name}`);
	if (!dataset.includes('/')) throw new InputError('Remora never rolls back a pool.');
	if (isProtectedDataset(dataset)) throw new InputError('Remora leaves system datasets alone.');
	if (body.confirm !== dataset) throw new InputError('Type the dataset name to confirm.');
	return { dataset, name: body.name };
}

/** Why this snapshot can't be rolled back to, given a freshly read list (newest first); null when it can. */
export function rollbackBlocked(name: string, snapshots: ReadonlyArray<{ name: string }>): string | null {
	const newest = snapshots[0];
	if (!newest || !snapshots.some((s) => s.name === name)) return 'That snapshot is no longer there. Reload the list.';
	if (newest.name !== name) {
		const newer = snapshots.findIndex((s) => s.name === name);
		return `${newer} newer snapshot${newer === 1 ? '' : 's'} would be destroyed. Rolling back only goes to the newest snapshot: delete the newer ones first if you mean that.`;
	}
	return null;
}

export interface CloneInput {
	/** Full snapshot name, dataset@snap. */
	snapshot: string;
	/** The snapshot's dataset. */
	dataset: string;
	/** The new dataset's full name, parent/name. */
	target: string;
	parent: string;
}

/** A snapshot to clone, the parent for the new dataset and its name; nothing else. */
export function parseCloneInput(raw: unknown): CloneInput {
	const body = asObject(raw, ['name', 'parent', 'newName']);
	if (typeof body.name !== 'string') throw new InputError('Pick a snapshot.');
	const [dataset, snap, ...rest] = body.name.split('@');
	if (rest.length || !dataset || !snap || !isDatasetName(dataset) || !SNAPSHOT_NAME.test(snap)) throw new InputError(`Not a snapshot name: ${body.name}`);
	if (isProtectedDataset(dataset)) throw new InputError('Remora leaves system datasets alone.');
	const parent = typeof body.parent === 'string' ? body.parent.trim() : '';
	if (!isDatasetName(parent) || parent.includes(' ')) throw new InputError('Pick the dataset to put the clone under.');
	if (isProtectedDataset(parent)) throw new InputError('Remora leaves system datasets alone.');
	const name = typeof body.newName === 'string' ? body.newName.trim() : '';
	if (!isDatasetComponent(name) || name.startsWith('.')) throw new InputError('A dataset name uses letters, digits and _ . : - only (no spaces or /), and starts with a letter or digit.');
	if (dataset.split('/')[0] !== parent.split('/')[0]) throw new InputError(`A clone stays in the pool of its snapshot (${dataset.split('/')[0]}).`);
	return { snapshot: body.name, dataset, parent, target: `${parent}/${name}` };
}

/** Why the clone can't be made, given the two datasets as TrueNAS reports them; null when it can. */
export function cloneBlocked(
	source: { name: string; encrypted: boolean; edit_blocked: string | null },
	parent: { name: string; encrypted: boolean; edit_blocked: string | null }
): string | null {
	if (source.edit_blocked) return `${source.name}: ${source.edit_blocked}`;
	if (parent.edit_blocked) return `${parent.name}: ${parent.edit_blocked}`;
	if (source.encrypted) return `${source.name} is encrypted. Remora doesn't clone encrypted datasets.`;
	if (parent.encrypted) return `${parent.name} is encrypted. Remora doesn't put clones in encrypted datasets.`;
	return null;
}

export function createSnapshot(writer: Writer, actor: Actor, input: CreateSnapshotInput) {
	const target = `snapshot ${input.dataset}@${input.name}${input.recursive ? ' (and the datasets below it)' : ''}`;
	return writer.run(actor, 'pool.snapshot.create', [{ dataset: input.dataset, name: input.name, recursive: input.recursive }], target);
}

/** No options set: not recursive (no newer snapshots or clones destroyed), no children, not forced. */
export function rollbackSnapshot(writer: Writer, actor: Actor, name: string) {
	return writer.run(actor, 'pool.snapshot.rollback', [name], `rollback to ${name}`);
}

/** Only the snapshot and the new name: no dataset_properties (the clone takes the snapshot's), and no promote. */
export function cloneSnapshot(writer: Writer, actor: Actor, input: CloneInput) {
	return writer.run(actor, 'pool.snapshot.clone', [{ snapshot: input.snapshot, dataset_dst: input.target }], `clone ${input.snapshot} to ${input.target}`);
}

/** One snapshot, by full name. No options: `recursive` would also delete same-named snapshots of children. */
export function deleteSnapshot(writer: Writer, actor: Actor, name: string) {
	return writer.run(actor, 'pool.snapshot.delete', [name], `snapshot ${name}`);
}
