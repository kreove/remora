/**
 * Creating and deleting snapshots. Create takes a snapshot of one dataset (optionally with
 * the datasets below it) under an explicit name; delete removes single snapshots by full
 * name, never recursively, and only ones Remora has just listed.
 *
 * Rollback is deliberately not offered: it destroys everything written since the snapshot.
 */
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

export function createSnapshot(writer: Writer, actor: Actor, input: CreateSnapshotInput) {
	const target = `snapshot ${input.dataset}@${input.name}${input.recursive ? ' (and the datasets below it)' : ''}`;
	return writer.run(actor, 'pool.snapshot.create', [{ dataset: input.dataset, name: input.name, recursive: input.recursive }], target);
}

/** One snapshot, by full name. No options: `recursive` would also delete same-named snapshots of children. */
export function deleteSnapshot(writer: Writer, actor: Actor, name: string) {
	return writer.run(actor, 'pool.snapshot.delete', [name], `snapshot ${name}`);
}
