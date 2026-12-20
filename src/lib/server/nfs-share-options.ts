/**
 * The access options of an NFS share (user's request 2026-12-20: "NFS share options"; role SHARING_NFS_WRITE, which every write key already holds, so nothing new on the allowlist:
 * `sharing.nfs.update` is already listed for the basic editor). One `POST /api/shares/nfs-options {id, mapping?, security?, acceptRoot?, acceptSecurityChange?}` per change;
 * `parseNfsOptionsInput` refuses every key it does not know.
 *
 * Sent, and nothing else, not a job: `sharing.nfs.update [id, {maproot_user, maproot_group, mapall_user, mapall_group, security}]` with only what differs (a mapping is sent as all four
 * fields so the other kind is cleared with null in the same call). Never the path, the networks or hosts (the basic editor), aliases (TrueNAS ignores them), `expose_snapshots` (needs a license),
 * `enabled` or `ro`.
 *
 * Rules, on a fresh read (a share list or account list that could not be read stops the change):
 *  - the share exists and is not one of Remora's own Files exports (those are read-only for the cluster's nodes and never mapped);
 *  - "map root to" and "map everyone to" are alternatives, never both; a group is mapped only together with a user (TrueNAS refuses it otherwise);
 *  - a mapped user or group must exist on the server (directory accounts too);
 *  - mapping to root (the name root or wheel, or uid or gid 0) needs the tick `acceptRoot`: the clients it covers then act as root on the files;
 *  - a security list that no longer includes SYS (an empty list means SYS) needs the tick `acceptSecurityChange`: clients that connect the plain way would be refused. TrueNAS decides
 *    whether Kerberos is set up.
 * NFS applies the change to the export without a restart; clients that already have it mounted pick it up as they go. The audit line names the new mapping (who the files are handed to is the point).
 */
import { asObject } from './user-writes.ts';
import { InputError } from './shares.ts';
import {
	SECURITY_FLAVOURS,
	cleanName,
	describeMapping,
	dropsSys,
	mapsToRoot,
	mappingOf,
	mappingProblem,
	sortFlavours,
	updateFields,
	type MapMode,
	type NfsMapping,
	type NfsOptionsChange,
	type NfsOptionsFacts,
	type SecurityFlavour
} from '../nfs-share-options.ts';
import { isFilesExport } from '../shares-hide.ts';
import type { Actor, Writer } from './writer.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});

export interface NfsOptionsInput extends NfsOptionsChange {
	id: number;
	acceptRoot: boolean;
	acceptSecurityChange: boolean;
}

/** The accounts a mapping may name, from a fresh read; null when they could not be read. */
export interface NfsAccountFacts {
	users: Array<{ name: string; uid: number }>;
	groups: Array<{ name: string; gid: number }>;
}

/** One share of `sharing.nfs.query` as the options dialog reads it. Null when it lacks what a safe change needs. */
export function toNfsOptions(raw: unknown): NfsOptionsFacts | null {
	const s = obj(raw);
	if (typeof s.id !== 'number' || typeof s.path !== 'string') return null;
	if (!Array.isArray(s.security) || !s.security.every((x) => (SECURITY_FLAVOURS as readonly string[]).includes(x as string))) return null;
	return {
		id: s.id,
		path: s.path,
		filesExport: isFilesExport({ comment: s.comment }),
		mapping: mappingOf(s as Parameters<typeof mappingOf>[0]),
		security: sortFlavours(s.security as SecurityFlavour[])
	};
}

export function parseNfsOptionsInput(raw: unknown): NfsOptionsInput {
	const body = asObject(raw, ['id', 'mapping', 'security', 'acceptRoot', 'acceptSecurityChange']);
	if (typeof body.id !== 'number' || !Number.isInteger(body.id) || body.id < 0) throw new InputError('Pick a share.');
	const out: NfsOptionsInput = { id: body.id, acceptRoot: false, acceptSecurityChange: false };
	for (const k of ['acceptRoot', 'acceptSecurityChange'] as const) {
		if (body[k] === undefined) continue;
		if (typeof body[k] !== 'boolean') throw new InputError(`${k} must be true or false.`);
		out[k] = body[k] as boolean;
	}
	if (body.mapping !== undefined) {
		const m = asObject(body.mapping, ['mode', 'user', 'group']);
		if (m.mode !== 'none' && m.mode !== 'root' && m.mode !== 'all') throw new InputError('Pick no mapping, map root, or map everyone.');
		for (const k of ['user', 'group'] as const) if (m[k] !== undefined && m[k] !== null && typeof m[k] !== 'string') throw new InputError(`The ${k} must be a name.`);
		const mapping: NfsMapping = { mode: m.mode as MapMode, user: cleanName(m.user), group: cleanName(m.group) };
		const problem = mappingProblem(mapping);
		if (problem) throw new InputError(problem);
		out.mapping = mapping;
	}
	if (body.security !== undefined) {
		if (!Array.isArray(body.security) || body.security.some((x) => !(SECURITY_FLAVOURS as readonly string[]).includes(x as string))) throw new InputError('Security must be a list of SYS, KRB5, KRB5I and KRB5P.');
		if (new Set(body.security).size !== body.security.length) throw new InputError('A security flavour is on the list twice.');
		out.security = sortFlavours(body.security as SecurityFlavour[]);
	}
	if (out.mapping === undefined && out.security === undefined) throw new InputError('Nothing to change.');
	return out;
}

/** Why the change is refused on what TrueNAS holds now (null: go ahead). */
export function nfsOptionsBlocked(input: NfsOptionsInput, facts: NfsOptionsFacts | null | 'unreadable', accounts: NfsAccountFacts | null): string | null {
	if (facts === 'unreadable') return 'The NFS shares could not be read, so nothing is changed.';
	if (!facts) return 'There is no such NFS share (it may have just been removed).';
	if (facts.filesExport) return `${facts.path} is one of Remora's own exports for the Files page: those are read-only for the cluster's nodes and never mapped. Nothing is changed.`;
	const change = updateFields(facts, input);
	if (Object.keys(change).length === 0) return 'Nothing to change.';
	if (input.mapping && 'maproot_user' in change) {
		if (!accounts) return 'The users and groups of this server could not be read, so a mapping is not changed.';
		const m = input.mapping;
		const u = m.user ? accounts.users.find((x) => x.name.toLowerCase() === m.user!.toLowerCase()) : null;
		const g = m.group ? accounts.groups.find((x) => x.name.toLowerCase() === m.group!.toLowerCase()) : null;
		if (m.user && !u) return `There is no user called ${m.user} on this server.`;
		if (m.group && !g) return `There is no group called ${m.group} on this server.`;
		if (m.mode !== 'none' && mapsToRoot({ ...m, user: u?.name ?? m.user, group: g?.name ?? m.group }, { user: u?.uid ?? null, group: g?.gid ?? null }) && !input.acceptRoot) {
			return `That hands the files to root: ${m.mode === 'all' ? 'every client it covers' : "each client's root"} would act as root on them. Tick the box that you want that.`;
		}
	}
	if (input.security && 'security' in change && dropsSys(facts.security, input.security) && !input.acceptSecurityChange) {
		return 'That list no longer includes SYS, so clients that connect the plain way would be refused. Tick the box that you want that.';
	}
	return null;
}

export async function runNfsOptions(writer: Writer, actor: Actor, input: NfsOptionsInput, facts: NfsOptionsFacts): Promise<void> {
	const params = updateFields(facts, input);
	const parts: string[] = [];
	if (input.mapping && 'maproot_user' in params) parts.push(`mapping: ${describeMapping(input.mapping)}`);
	if ('security' in params) parts.push(`security: ${(params.security as string[]).join('+') || 'default'}`);
	await writer.run(actor, 'sharing.nfs.update', [facts.id, params] as never, `change the access options of NFS share ${facts.path} (${parts.join('; ')})`);
}
