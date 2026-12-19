/**
 * The share-level permissions of an SMB share (user's request 2026-12-20: "build the SMB share permissions"; role SHARING_SMB_WRITE, which every write key already holds).
 * One `POST /api/shares/smb-acl {share, entries, acceptNoAccess?}` replaces the share's whole list; `parseShareAclInput` refuses every key it does not know, in the body, in an entry and in its principal.
 *
 * Sent, and nothing else, not a job: `sharing.smb.setacl [{share_name, share_acl: [{ae_perm: FULL|CHANGE|READ, ae_type: ALLOWED|DENIED, one of ae_who_sid | ae_who_id {id_type, id} | ae_who_str}]}]`.
 * Never `CUSTOM` (TrueNAS reports it for a list edited by other means and refuses it on update). Read: `sharing.smb.getacl [{share_name}]` (read role SHARING_SMB_READ, so the read key may ask).
 *
 * Rules, on a fresh read (a part TrueNAS could not answer stops the change):
 *  - the share exists; the list has 1 to 50 entries; each has a level Remora can send;
 *  - a user or group picked by name must exist on the server (its id is looked up here: the browser never sends one for a name); a SID must look like one;
 *  - no principal twice with the same entry type (checked across every name TrueNAS and the request know for it);
 *  - something must change;
 *  - a list that lets nobody in (no ALLOWED entry, or Everyone refused: a refusal beats a grant) needs the tick `acceptNoAccess`.
 * Changing the list does not touch the folder's own permissions (the Files page and the dataset editor do that). The audit line names the new list: who gets what is the point of this change.
 */
import { asObject } from './user-writes.ts';
import { InputError } from './shares.ts';
import {
	ENTRY_TYPES,
	MAX_ENTRIES,
	SHARE_PERMS,
	SID_PATTERN,
	accountNameProblem,
	describeEntries,
	locksEveryoneOut,
	whoInputLabel,
	whoKey,
	whoLabel,
	type AclWho,
	type EntryInput,
	type EntryType,
	type ShareAclEntry,
	type SharePerm,
	type WhoInput
} from '../smb-acl.ts';
import type { Actor, Writer } from './writer.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});

/** `sharing.smb.getacl`'s answer as the page reads it. Null when TrueNAS' answer has no list at all (then nothing is decided on it). */
export function toShareAcl(raw: unknown): ShareAclEntry[] | null {
	const list = obj(raw).share_acl;
	if (!Array.isArray(list)) return null;
	const out: ShareAclEntry[] = [];
	for (const item of list) {
		const e = obj(item);
		const perm = e.ae_perm === 'FULL' || e.ae_perm === 'CHANGE' || e.ae_perm === 'READ' || e.ae_perm === 'CUSTOM' ? e.ae_perm : null;
		const type = e.ae_type === 'ALLOWED' || e.ae_type === 'DENIED' ? e.ae_type : null;
		if (!perm || !type) return null;
		const id = obj(e.ae_who_id);
		const who: AclWho = {
			sid: typeof e.ae_who_sid === 'string' && e.ae_who_sid ? e.ae_who_sid : null,
			id: (id.id_type === 'USER' || id.id_type === 'GROUP') && typeof id.id === 'number' && Number.isInteger(id.id) ? { type: id.id_type, id: id.id } : null,
			name: typeof e.ae_who_str === 'string' && e.ae_who_str ? e.ae_who_str : null
		};
		out.push({ perm, type, who });
	}
	return out;
}

export interface ShareAclInput {
	share: string;
	entries: EntryInput[];
	acceptNoAccess: boolean;
}

function parseWho(raw: unknown): WhoInput {
	const w = obj(raw);
	const keys = Object.keys(w);
	if (keys.length !== 1) throw new InputError('Each entry names its user or group in exactly one way.');
	const k = keys[0]!;
	const v = w[k];
	if (k === 'sid') {
		if (typeof v !== 'string' || !SID_PATTERN.test(v.trim())) throw new InputError('That is not a security identifier (it looks like S-1-5-21-…).');
		return { sid: v.trim() };
	}
	if (k === 'id') {
		const o = asObject(v, ['type', 'id']);
		if ((o.type !== 'USER' && o.type !== 'GROUP') || typeof o.id !== 'number' || !Number.isInteger(o.id) || o.id < 0 || o.id > 4294967295) throw new InputError('A numeric id is a user or group id (0 or more).');
		return { id: { type: o.type, id: o.id } };
	}
	if (k === 'user' || k === 'group') {
		if (typeof v !== 'string') throw new InputError('A name must be text.');
		const problem = accountNameProblem(v);
		if (problem) throw new InputError(problem);
		return k === 'user' ? { user: v.trim() } : { group: v.trim() };
	}
	throw new InputError(`Not accepted here: ${k}.`);
}

/** Strict: only these keys. */
export function parseShareAclInput(raw: unknown): ShareAclInput {
	const body = asObject(raw, ['share', 'entries', 'acceptNoAccess']);
	if (typeof body.share !== 'string' || !body.share.trim() || body.share.length > 80) throw new InputError('Pick the share.');
	if (!Array.isArray(body.entries)) throw new InputError('The entries must be a list.');
	if (body.entries.length > MAX_ENTRIES) throw new InputError(`A share has at most ${MAX_ENTRIES} permission entries.`);
	if (body.acceptNoAccess !== undefined && typeof body.acceptNoAccess !== 'boolean') throw new InputError('acceptNoAccess must be true or false.');
	const entries = body.entries.map((item, i): EntryInput => {
		const e = asObject(item, ['perm', 'type', 'who']);
		if (!(ENTRY_TYPES as readonly unknown[]).includes(e.type)) throw new InputError(`Entry ${i + 1}: pick Allow or Deny.`);
		if (!(SHARE_PERMS as readonly unknown[]).includes(e.perm)) throw new InputError(`Entry ${i + 1}: pick Full control, Change or Read.`);
		return { perm: e.perm as SharePerm, type: e.type as EntryType, who: parseWho(e.who) };
	});
	return { share: body.share.trim(), entries, acceptNoAccess: body.acceptNoAccess === true };
}

/** What the rules decide on, all read fresh; null where TrueNAS could not answer. */
export interface ShareAclFacts {
	shareNames: string[] | null;
	current: ShareAclEntry[] | null;
	/** `local` and `smb`: TrueNAS takes a local account only when it has SMB access; a directory account always. */
	users: Array<{ name: string; uid: number; local: boolean; smb: boolean }> | null;
	groups: Array<{ name: string; gid: number; local: boolean; smb: boolean }> | null;
}

interface Resolved {
	perm: SharePerm;
	type: EntryType;
	param: { ae_who_sid?: string; ae_who_id?: { id_type: 'USER' | 'GROUP'; id: number }; ae_who_str?: string };
	label: string;
	/** Every way this principal is known (a SID, an id, a name), so a principal named two ways is still one. */
	aliases: string[];
}

const lc = (s: string): string => s.toLowerCase();

/** Looks every principal up; a string is the reason it can't be sent. */
function resolve(input: ShareAclInput, facts: ShareAclFacts): Resolved[] | string {
	const out: Resolved[] = [];
	for (const [i, e] of input.entries.entries()) {
		const w = e.who;
		const n = i + 1;
		let param: Resolved['param'];
		let label = whoInputLabel(w);
		const aliases: string[] = [];
		if ('sid' in w) {
			param = { ae_who_sid: w.sid };
			aliases.push(`sid:${w.sid.toUpperCase()}`);
			const known = (facts.current ?? []).find((c) => c.who.sid?.toUpperCase() === w.sid.toUpperCase());
			if (known) {
				label = whoLabel(known.who);
				if (known.who.id) aliases.push(`${known.who.id.type}:${known.who.id.id}`);
				if (known.who.name) aliases.push(`name:${lc(known.who.name)}`);
			}
		} else if ('id' in w) {
			param = { ae_who_id: { id_type: w.id.type, id: w.id.id } };
			aliases.push(`${w.id.type}:${w.id.id}`);
			const known = (facts.current ?? []).find((c) => c.who.id?.type === w.id.type && c.who.id.id === w.id.id);
			if (known) {
				label = whoLabel(known.who);
				if (known.who.sid) aliases.push(`sid:${known.who.sid.toUpperCase()}`);
				if (known.who.name) aliases.push(`name:${lc(known.who.name)}`);
			}
		} else if ('user' in w) {
			if (!facts.users) return 'The users of this server could not be read.';
			const u = facts.users.find((x) => lc(x.name) === lc(w.user));
			if (!u) return `Entry ${n}: there is no user called ${w.user} on this server.`;
			if (u.local && !u.smb) return `Entry ${n}: ${u.name} is a local account without SMB access, which TrueNAS refuses here. Give it SMB access on the Users page first.`;
			param = { ae_who_id: { id_type: 'USER', id: u.uid } };
			label = u.name;
			aliases.push(`USER:${u.uid}`, `name:${lc(u.name)}`);
			const known = (facts.current ?? []).find((c) => c.who.id?.type === 'USER' && c.who.id.id === u.uid);
			if (known?.who.sid) aliases.push(`sid:${known.who.sid.toUpperCase()}`);
		} else {
			if (!facts.groups) return 'The groups of this server could not be read.';
			const g = facts.groups.find((x) => lc(x.name) === lc(w.group));
			if (!g) return `Entry ${n}: there is no group called ${w.group} on this server.`;
			if (g.local && !g.smb) return `Entry ${n}: ${g.name} is a local group without SMB access, which TrueNAS refuses here. Give it SMB access on the Users page first.`;
			param = { ae_who_id: { id_type: 'GROUP', id: g.gid } };
			label = g.name;
			aliases.push(`GROUP:${g.gid}`, `name:${lc(g.name)}`);
			const known = (facts.current ?? []).find((c) => c.who.id?.type === 'GROUP' && c.who.id.id === g.gid);
			if (known?.who.sid) aliases.push(`sid:${known.who.sid.toUpperCase()}`);
		}
		out.push({ perm: e.perm, type: e.type, param, label, aliases });
	}
	return out;
}

/** Why the change can't be made, given facts as just read (null: it can). */
export function shareAclBlocked(input: ShareAclInput, facts: ShareAclFacts): string | null {
	if (!facts.shareNames) return 'The SMB shares could not be read.';
	if (!facts.shareNames.includes(input.share)) return `There is no SMB share called ${input.share}.`;
	if (!facts.current) return `The current permissions of ${input.share} could not be read.`;
	if (input.entries.length < 1) return 'A share needs at least one permission entry (with none, nobody could be told what they may do).';
	const resolved = resolve(input, facts);
	if (typeof resolved === 'string') return resolved;
	for (let a = 0; a < resolved.length; a++) {
		for (let b = a + 1; b < resolved.length; b++) {
			if (resolved[a]!.type === resolved[b]!.type && resolved[a]!.aliases.some((x) => resolved[b]!.aliases.includes(x))) return `${resolved[a]!.label} is on the list twice as ${resolved[a]!.type === 'ALLOWED' ? 'allowed' : 'denied'}.`;
		}
	}
	const same =
		facts.current.length === resolved.length &&
		facts.current.every((c, i) => {
			const r = resolved[i]!;
			return c.perm === r.perm && c.type === r.type && r.aliases.includes(whoKey(c.who));
		});
	if (same) return 'Nothing to change.';
	if (locksEveryoneOut(input.entries.map((e) => ({ type: e.type, who: e.who }))) && !input.acceptNoAccess) {
		return 'This list would let nobody in (no entry allows anything, or Everyone is refused). Tick the box to accept that.';
	}
	return null;
}

/** The one call: the whole list, in the order given. */
export async function runShareAcl(writer: Writer, actor: Actor, input: ShareAclInput, facts: ShareAclFacts): Promise<void> {
	const resolved = resolve(input, facts);
	if (typeof resolved === 'string') throw new InputError(resolved);
	const target = `set the permissions of SMB share ${input.share} to: ${describeEntries(resolved.map((r) => ({ perm: r.perm, type: r.type, who: r.label })))}`;
	await writer.run(actor, 'sharing.smb.setacl', [{ share_name: input.share, share_acl: resolved.map((r) => ({ ae_perm: r.perm, ae_type: r.type, ...r.param })) }], target);
}
