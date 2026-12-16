/**
 * Changing an existing pool (user's OK 2026-12-10; key role POOL_WRITE, which also allows exporting and destroying pools: none of that is listed, so
 * the allowlist and the rules in lib/pool-edit.ts are the only line). Parses the request strictly, then builds exactly one call per action:
 *
 *   add-data   pool.update  [id, {topology: {data: [{type, disks}, …]}}]     (the pool's own layout; **erases the disks**)
 *   add-log    pool.update  [id, {topology: {log: [{type, disks}]}}]          (one disk or one mirror; erases the disks)
 *   add-cache  pool.update  [id, {topology: {cache: [{type: STRIPE, disks}]}}]
 *   add-spare  pool.update  [id, {topology: {spares: [disks]}}]
 *   autotrim   pool.update  [id, {autotrim: ON | OFF}]
 *   remove     pool.remove  [id, {label: guid}]                               (only a log, cache or spare device)
 *   replace    pool.replace [id, {label: guid, disk}]                         (erases the new disk)
 *   attach     pool.attach  [id, {target_vdev: guid, new_disk}]               (erases the new disk)
 *   detach     pool.detach  [id, {label: guid}]
 *   offline    pool.offline [id, {label: guid}]   online  pool.online [id, {label: guid}]
 *
 * Never `wipe`, `force`, `allow_duplicate_serials`, a dedup or special group, dRAID, encryption or any other pool property. The pool and the free
 * disks are read fresh by the caller (`hub.poolEditState`) and every rule is checked again here.
 */
import type { Params } from '../api/types.ts';
import { DISK_NAME } from '../pool-create.ts';
import { dataLayout, describeEdit, EDIT_ACTIONS, type EditablePool, type EditAction, type PoolEditInput } from '../pool-edit.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

const GUID = /^[0-9]{1,24}$/;
const POOL_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,49}$/;

const KEYS: Record<EditAction, readonly string[]> = {
	'add-data': ['groups'],
	'add-log': ['disks'],
	'add-cache': ['disks'],
	'add-spare': ['disks'],
	remove: ['guid'],
	replace: ['guid', 'disk'],
	offline: ['guid'],
	online: ['guid'],
	attach: ['guid', 'disk'],
	detach: ['guid'],
	autotrim: ['enable']
};

function diskList(v: unknown, max: number): string[] {
	if (!Array.isArray(v) || v.length < 1 || v.length > max || v.some((d) => typeof d !== 'string' || !DISK_NAME.test(d))) throw new InputError('Pick the disks.');
	return v as string[];
}

export function parsePoolEditInput(raw: unknown): PoolEditInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const action = body.action;
	if (typeof action !== 'string' || !EDIT_ACTIONS.includes(action as EditAction)) throw new InputError('Pick what to do.');
	const allowed = new Set(['pool', 'action', 'confirm', 'acceptNoRedundancy', ...KEYS[action as EditAction]]);
	const unknown = Object.keys(body).filter((k) => !allowed.has(k));
	if (unknown.length) throw new InputError(`Not accepted here: ${unknown.join(', ')}.`);
	const pool = typeof body.pool === 'string' ? body.pool.trim() : '';
	if (!POOL_NAME.test(pool)) throw new InputError('Pick a pool.');
	if (body.confirm !== undefined && typeof body.confirm !== 'string') throw new InputError('Type the pool name to confirm.');
	if (body.acceptNoRedundancy !== undefined && typeof body.acceptNoRedundancy !== 'boolean') throw new InputError('acceptNoRedundancy must be true or false.');
	const out: PoolEditInput = { pool, action: action as EditAction, confirm: typeof body.confirm === 'string' ? body.confirm.trim() : '', acceptNoRedundancy: body.acceptNoRedundancy === true };
	if ('guid' in body) {
		if (typeof body.guid !== 'string' || !GUID.test(body.guid)) throw new InputError('Pick a disk or group from the list.');
		out.guid = body.guid;
	}
	if ('disk' in body) {
		if (typeof body.disk !== 'string' || !DISK_NAME.test(body.disk)) throw new InputError('Pick a disk.');
		out.disk = body.disk;
	}
	if ('disks' in body) out.disks = diskList(body.disks, 64);
	if ('groups' in body) {
		if (!Array.isArray(body.groups) || body.groups.length < 1 || body.groups.length > 64) throw new InputError('Pick the disks.');
		out.groups = body.groups.map((g) => diskList(g, 64));
	}
	if ('enable' in body) {
		if (typeof body.enable !== 'boolean') throw new InputError('enable must be true or false.');
		out.enable = body.enable;
	}
	const need = KEYS[out.action];
	for (const k of need) if (!(k in body)) throw new InputError(`Missing: ${k}.`);
	return out;
}

/** The one call for this change. Throws if the pool is not in a state this builds a call for (the caller has checked the rules before). */
export function poolEditCall(
	input: PoolEditInput,
	id: number,
	pool: EditablePool,
	/** The new disk's identifier, which `pool.replace` wants in place of its name (see `diskIdentifierQuery`). */
	diskKey?: string
): { method: 'pool.update'; params: Params<'pool.update'> } | { method: 'pool.remove'; params: Params<'pool.remove'> } | { method: 'pool.replace'; params: Params<'pool.replace'> } | { method: 'pool.attach'; params: Params<'pool.attach'> } | { method: 'pool.detach'; params: Params<'pool.detach'> } | { method: 'pool.offline'; params: Params<'pool.offline'> } | { method: 'pool.online'; params: Params<'pool.online'> } {
	const guid = input.guid ?? '';
	switch (input.action) {
		case 'add-data': {
			const layout = dataLayout(pool);
			const [first, ...rest] = (input.groups ?? []).map((disks) => ({ type: layout ?? 'STRIPE', disks }));
			if (!layout || !first) throw new InputError('Pick the disks.');
			return { method: 'pool.update', params: [id, { topology: { data: [first, ...rest] } }] };
		}
		case 'add-log': {
			const disks = input.disks ?? [];
			return { method: 'pool.update', params: [id, { topology: { log: [{ type: disks.length > 1 ? 'MIRROR' : 'STRIPE', disks }] } }] };
		}
		case 'add-cache':
			return { method: 'pool.update', params: [id, { topology: { cache: [{ type: 'STRIPE', disks: input.disks ?? [] }] } }] };
		case 'add-spare':
			return { method: 'pool.update', params: [id, { topology: { spares: input.disks ?? [] } }] };
		case 'autotrim':
			return { method: 'pool.update', params: [id, { autotrim: input.enable ? 'ON' : 'OFF' }] };
		case 'remove':
			return { method: 'pool.remove', params: [id, { label: guid }] };
		case 'replace':
			return { method: 'pool.replace', params: [id, { label: guid, disk: diskKey ?? input.disk ?? '' }] };
		case 'attach':
			return { method: 'pool.attach', params: [id, { target_vdev: guid, new_disk: input.disk ?? '' }] };
		case 'detach':
			return { method: 'pool.detach', params: [id, { label: guid }] };
		case 'offline':
			return { method: 'pool.offline', params: [id, { label: guid }] };
		case 'online':
			return { method: 'pool.online', params: [id, { label: guid }] };
	}
}

/** Runs the change. The audit target names the pool and the devices (kernel names, never serial numbers). A job returns its id. */
export async function editPool(writer: Writer, actor: Actor, input: PoolEditInput, id: number, pool: EditablePool, diskKey?: string): Promise<{ jobId: number | null }> {
	const call = poolEditCall(input, id, pool, diskKey);
	const target = describeEdit(input, pool);
	// one writer.run per branch keeps each method's parameter type checked
	let jobId: number | undefined;
	switch (call.method) {
		case 'pool.update':
			jobId = (await writer.run(actor, 'pool.update', call.params, target)).jobId;
			break;
		case 'pool.remove':
			jobId = (await writer.run(actor, 'pool.remove', call.params, target)).jobId;
			break;
		case 'pool.replace':
			jobId = (await writer.run(actor, 'pool.replace', call.params, target)).jobId;
			break;
		case 'pool.attach':
			jobId = (await writer.run(actor, 'pool.attach', call.params, target)).jobId;
			break;
		case 'pool.detach':
			await writer.run(actor, 'pool.detach', call.params, target);
			break;
		case 'pool.offline':
			await writer.run(actor, 'pool.offline', call.params, target);
			break;
		case 'pool.online':
			await writer.run(actor, 'pool.online', call.params, target);
			break;
	}
	return { jobId: jobId ?? null };
}
