/**
 * Creating a ZFS pool (user's OK 2026-12-10: data groups only, only disks TrueNAS reports as unused, no encryption; key role POOL_WRITE,
 * which also allows exporting and destroying pools and replacing disks: none of that is listed, so the allowlist is the only line).
 *
 * `pool.create` only, sent as `[{name, topology: {data: [{type, disks}]}, encryption: false}]` and nothing else: no log, cache, spare, special
 * or dedup group, no dRAID, no `allow_duplicate_serials`, no encryption, checksum or deduplication settings. **It erases the disks it uses.**
 * So the disks are read fresh and checked on the server just before: TrueNAS must list each as unused (`disk.details`), none may be in a
 * pool's topology, none may carry an imported or exported pool, and the caller must type the new pool's name.
 */
import type { Params } from '../api/types.ts';
import { checkDraft, DISK_NAME, layoutOf, poolNameProblem, type DraftCheck, type FreeDisk, type LayoutType, type PoolDraft } from '../pool-create.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export interface PoolCreateInput extends PoolDraft {
	/** The new pool's name, typed again. */
	confirm: string;
	/** Ticked for a stripe: the person has read that it has no redundancy. */
	acceptNoRedundancy: boolean;
}

const KEYS = new Set(['name', 'type', 'groups', 'confirm', 'acceptNoRedundancy']);

export function parsePoolCreateInput(raw: unknown): PoolCreateInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const unknown = Object.keys(body).filter((k) => !KEYS.has(k));
	if (unknown.length) throw new InputError(`Not accepted here: ${unknown.join(', ')}.`);
	const name = typeof body.name === 'string' ? body.name.trim() : '';
	const nameProblem = poolNameProblem(name);
	if (nameProblem) throw new InputError(nameProblem);
	const type = typeof body.type === 'string' ? body.type : '';
	if (!layoutOf(type)) throw new InputError('Pick a layout.');
	if (!Array.isArray(body.groups) || body.groups.length < 1 || body.groups.length > 64) throw new InputError('Pick the disks.');
	const groups = body.groups.map((g) => {
		if (!Array.isArray(g) || g.length < 1 || g.length > 64 || g.some((d) => typeof d !== 'string' || !DISK_NAME.test(d))) throw new InputError('Pick the disks.');
		return g as string[];
	});
	if (body.confirm !== undefined && typeof body.confirm !== 'string') throw new InputError('Type the pool name to confirm.');
	if (body.acceptNoRedundancy !== undefined && typeof body.acceptNoRedundancy !== 'boolean') throw new InputError('acceptNoRedundancy must be true or false.');
	return { name, type: type as LayoutType, groups, confirm: typeof body.confirm === 'string' ? body.confirm.trim() : '', acceptNoRedundancy: body.acceptNoRedundancy === true };
}

export interface FreeDisks {
	disks: FreeDisk[];
	/** Disks TrueNAS lists as unused that Remora leaves out because a pool (imported or exported) still marks them. */
	left_out: number;
	/** Names of the pools still marked on those left-out disks (an exported pool can be imported again): a new pool may not take them. */
	marked_pools: string[];
}

/**
 * The free disks from a `disk.details` UNUSED answer, minus any in a pool's topology and any that still carry an imported or exported pool.
 * Keeps only name, size, type, model and rotation: the serial number, identifiers and LUN id are never read on.
 */
export function toFreeDisks(unused: unknown, pools: unknown): FreeDisks {
	const inPools = new Set<string>();
	const walk = (v: unknown): void => {
		if (Array.isArray(v)) return v.forEach(walk);
		if (!v || typeof v !== 'object') return;
		const o = v as Record<string, unknown>;
		if (typeof o.disk === 'string') inPools.add(o.disk);
		for (const k of Object.keys(o)) if (k !== 'disk') walk(o[k]);
	};
	for (const p of Array.isArray(pools) ? pools : []) walk((p as { topology?: unknown })?.topology);

	const rows = Array.isArray(unused) ? unused : [];
	const disks: FreeDisk[] = [];
	let left_out = 0;
	const marked_pools = new Set<string>();
	for (const r of rows) {
		if (!r || typeof r !== 'object') continue;
		const d = r as Record<string, unknown>;
		const name = typeof d.name === 'string' ? d.name : '';
		const size = typeof d.size === 'number' ? d.size : typeof d.mediasize === 'number' ? d.mediasize : 0;
		if (!DISK_NAME.test(name) || !(size > 0)) continue;
		const marked = (typeof d.exported_zpool === 'string' && d.exported_zpool !== '') || (typeof d.imported_zpool === 'string' && d.imported_zpool !== '');
		if (marked || inPools.has(name)) {
			for (const p of [d.exported_zpool, d.imported_zpool]) if (typeof p === 'string' && p) marked_pools.add(p);
			left_out++;
			continue;
		}
		disks.push({ name, size, type: typeof d.type === 'string' ? d.type : 'UNKNOWN', model: typeof d.model === 'string' ? d.model : '', rotationrate: typeof d.rotationrate === 'number' ? d.rotationrate : null });
	}
	disks.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
	return { disks, left_out, marked_pools: [...marked_pools].sort() };
}

/** The names of the pools in a `pool.query` answer (name only). */
export function poolNames(pools: unknown): string[] {
	return (Array.isArray(pools) ? pools : []).flatMap((p) => (p && typeof (p as { name?: unknown }).name === 'string' ? [(p as { name: string }).name] : []));
}

/** Names that can't be used: pools that exist and pools still marked on a disk (importable). */
export function checkInput(input: PoolCreateInput, free: FreeDisks, taken: readonly string[]): DraftCheck & { blocked: string | null } {
	const check = checkDraft(input, free.disks, taken);
	let blocked: string | null = check.problems[0] ?? null;
	if (!blocked && input.confirm !== input.name) blocked = 'Type the pool name to confirm.';
	if (!blocked && input.type === 'STRIPE' && !input.acceptNoRedundancy) blocked = 'A stripe has no redundancy: tick the box to say you have read that.';
	return { ...check, blocked };
}

/** The one call: data groups of one layout, no encryption, nothing else. */
export function poolCreateParams(input: PoolDraft): Params<'pool.create'> {
	const [first, ...rest] = input.groups.map((disks) => ({ type: input.type, disks }));
	if (!first) throw new InputError('Pick the disks.');
	return [{ name: input.name, topology: { data: [first, ...rest] }, encryption: false }];
}

function describe(input: PoolDraft): string {
	const disks = input.groups.reduce((n, g) => n + g.length, 0);
	const groups = input.groups.length === 1 ? 'one group' : `${input.groups.length} groups`;
	return `create pool ${input.name} (${input.type}, ${groups}, ${disks} disk${disks === 1 ? '' : 's'}: ${input.groups.map((g) => g.join('+')).join(' | ')})`;
}

/** `pool.create` is a job: the result is its id. The audit target names the pool, layout and disks (device names, never serial numbers). */
export function createPool(writer: Writer, actor: Actor, input: PoolDraft) {
	return writer.run(actor, 'pool.create', poolCreateParams(input), describe(input));
}
