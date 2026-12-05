/**
 * Changing a file's or folder's access control list, through TrueNAS (filesystem.setacl on the write
 * connection; it runs as a TrueNAS job). Used by the ACL editor in the Files page's Properties dialog.
 *
 * Limits, enforced here and again by the route:
 * - The ACL type is never changed: what is sent has to be the type TrueNAS reports for that path.
 * - The owner and group are not touched here (the permissions editor does that); `stripacl` and
 *   `traverse` are never sent, so an ACL is never thrown away and recursion stays inside one dataset.
 * - Never a pool folder, a system dataset, a shortcut, or anything but a file or folder.
 */
import {
	describeAce,
	NFS4_FLAGS,
	NFS4_PERMS,
	NFS4_TAGS,
	POSIX_TAGS,
	type Nfs4Ace,
	type Nfs4Flag,
	type Nfs4Perm,
	type PosixAce
} from '../acl.ts';
import { normalizePath } from '../files.ts';
import { blockedReason } from './file-permissions.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export const MAX_ACES = 100;
const MAX_ID = 4294967294;
/** Names as ACLs see them: local, DOMAIN\name or name@domain, and AD groups often have spaces ("AD\domain users"). */
const ACL_NAME = /^[A-Za-z0-9_]([A-Za-z0-9_.@\\ -]{0,62}[A-Za-z0-9_.$])?$/;

export type AclInput = { path: string; recursive: boolean } & (
	| { acltype: 'NFS4'; entries: Nfs4Ace[]; flags: { autoinherit: boolean; protected: boolean } }
	| { acltype: 'POSIX1E'; entries: PosixAce[] }
);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Only the keys in `allowed`, each a boolean (missing ones are false). */
function flagSet<K extends string>(raw: unknown, allowed: readonly K[], what: string, n: number): Record<K, boolean> {
	if (raw === undefined || raw === null) return Object.fromEntries(allowed.map((k) => [k, false])) as Record<K, boolean>;
	if (!isObject(raw)) throw new InputError(`Entry ${n}: ${what} must be an object.`);
	const extra = Object.keys(raw).filter((k) => !(allowed as readonly string[]).includes(k));
	if (extra.length) throw new InputError(`Entry ${n}: unknown ${what}: ${extra.join(', ')}.`);
	for (const [k, v] of Object.entries(raw)) if (typeof v !== 'boolean') throw new InputError(`Entry ${n}: ${what} ${k} must be true or false.`);
	return Object.fromEntries(allowed.map((k) => [k, raw[k] === true])) as Record<K, boolean>;
}

/** The user or group of a USER/GROUP entry: a numeric id, or a name (digits only count as an id). */
function subject(e: Record<string, unknown>, n: number, kind: string): { id: number | null; who: string | null } {
	if (typeof e.id === 'number') {
		if (!Number.isInteger(e.id) || e.id < 0 || e.id > MAX_ID) throw new InputError(`Entry ${n}: the ${kind} id is not valid.`);
		// The name rides along for the log only (what is sent is the id): TrueNAS shows it next to the id.
		const label = typeof e.who === 'string' && ACL_NAME.test(e.who.trim()) ? e.who.trim() : null;
		return { id: e.id, who: label };
	}
	const who = typeof e.who === 'string' ? e.who.trim() : '';
	if (!who) throw new InputError(`Entry ${n}: a ${kind} entry needs a ${kind} name or id.`);
	if (/^\d{1,10}$/.test(who)) {
		const id = Number(who);
		if (id > MAX_ID) throw new InputError(`Entry ${n}: the ${kind} id is not valid.`);
		return { id, who: null };
	}
	if (!ACL_NAME.test(who)) throw new InputError(`Entry ${n}: "${who}" is not a ${kind} name.`);
	return { id: null, who };
}

function nfs4Entry(raw: unknown, n: number): Nfs4Ace {
	if (!isObject(raw)) throw new InputError(`Entry ${n} must be an object.`);
	const extra = Object.keys(raw).filter((k) => !['tag', 'type', 'id', 'who', 'perms', 'flags'].includes(k));
	if (extra.length) throw new InputError(`Entry ${n}: not accepted here: ${extra.join(', ')}.`);
	const tag = raw.tag as Nfs4Ace['tag'];
	if (!NFS4_TAGS.includes(tag)) throw new InputError(`Entry ${n}: the tag must be one of ${NFS4_TAGS.join(', ')}.`);
	if (raw.type !== 'ALLOW' && raw.type !== 'DENY') throw new InputError(`Entry ${n}: the type must be ALLOW or DENY.`);
	const named = tag === 'USER' || tag === 'GROUP' ? subject(raw, n, tag === 'USER' ? 'user' : 'group') : { id: null, who: null };
	const perms = flagSet<Nfs4Perm>(raw.perms, NFS4_PERMS, 'permission', n);
	const flags = flagSet<Nfs4Flag>(raw.flags, NFS4_FLAGS, 'flag', n);
	if ((flags.INHERIT_ONLY || flags.NO_PROPAGATE_INHERIT) && !flags.FILE_INHERIT && !flags.DIRECTORY_INHERIT) {
		throw new InputError(`Entry ${n}: "inherit only" and "only direct children" need files or folders to inherit it.`);
	}
	return { tag, type: raw.type, ...named, perms, flags };
}

function posixEntry(raw: unknown, n: number): PosixAce {
	if (!isObject(raw)) throw new InputError(`Entry ${n} must be an object.`);
	const extra = Object.keys(raw).filter((k) => !['tag', 'id', 'who', 'perms', 'default'].includes(k));
	if (extra.length) throw new InputError(`Entry ${n}: not accepted here: ${extra.join(', ')}.`);
	const tag = raw.tag as PosixAce['tag'];
	if (!POSIX_TAGS.includes(tag)) throw new InputError(`Entry ${n}: the tag must be one of ${POSIX_TAGS.join(', ')}.`);
	if (typeof raw.default !== 'boolean') throw new InputError(`Entry ${n}: default must be true or false.`);
	const named = tag === 'USER' || tag === 'GROUP' ? subject(raw, n, tag === 'USER' ? 'user' : 'group') : { id: null, who: null };
	const p = flagSet<'READ' | 'WRITE' | 'EXECUTE'>(raw.perms, ['READ', 'WRITE', 'EXECUTE'], 'permission', n);
	return { tag, ...named, perms: p, default: raw.default };
}

/** A POSIX ACL needs its three base entries, and a mask as soon as it names a user or group. */
function checkPosixShape(entries: PosixAce[]): void {
	for (const isDefault of [false, true]) {
		const set = entries.filter((e) => e.default === isDefault);
		if (set.length === 0) continue;
		const label = isDefault ? 'The default entries' : 'The entries';
		for (const tag of ['USER_OBJ', 'GROUP_OBJ', 'OTHER'] as const) {
			if (set.filter((e) => e.tag === tag).length !== 1) throw new InputError(`${label} need exactly one ${tag} (${tag === 'USER_OBJ' ? 'owner' : tag === 'GROUP_OBJ' ? 'owning group' : 'everyone else'}) entry.`);
		}
		const masks = set.filter((e) => e.tag === 'MASK').length;
		const named = set.some((e) => e.tag === 'USER' || e.tag === 'GROUP');
		if (masks > 1 || (named && masks !== 1)) throw new InputError(`${label} need exactly one MASK entry when they name a user or group.`);
		if (!named && masks === 1) throw new InputError(`${label} have a MASK entry but no named user or group.`);
	}
	if (!entries.some((e) => !e.default)) throw new InputError('The ACL needs its regular entries; default entries alone are not enough.');
}

export function parseAclInput(raw: unknown): AclInput {
	if (!isObject(raw)) throw new InputError('Expected a JSON object.');
	const extra = Object.keys(raw).filter((k) => !['path', 'acltype', 'entries', 'flags', 'recursive'].includes(k));
	if (extra.length) throw new InputError(`Not accepted here: ${extra.join(', ')}.`);
	const path = normalizePath(raw.path);
	const problem = blockedReason(path);
	if (problem) throw new InputError(problem);
	if (raw.recursive !== undefined && typeof raw.recursive !== 'boolean') throw new InputError('recursive must be true or false.');
	const recursive = raw.recursive === true;
	if (!Array.isArray(raw.entries) || raw.entries.length === 0) throw new InputError('An ACL needs at least one entry.');
	if (raw.entries.length > MAX_ACES) throw new InputError(`At most ${MAX_ACES} entries.`);
	if (raw.acltype === 'NFS4') {
		const f = raw.flags;
		if (f !== undefined && !isObject(f)) throw new InputError('flags must be an object.');
		const extraFlags = Object.keys(f ?? {}).filter((k) => k !== 'autoinherit' && k !== 'protected');
		if (extraFlags.length) throw new InputError(`Not accepted in flags: ${extraFlags.join(', ')}.`);
		for (const k of ['autoinherit', 'protected']) if (f?.[k] !== undefined && typeof f[k] !== 'boolean') throw new InputError(`${k} must be true or false.`);
		return {
			path,
			recursive,
			acltype: 'NFS4',
			entries: raw.entries.map((e, i) => nfs4Entry(e, i + 1)),
			flags: { autoinherit: f?.autoinherit === true, protected: f?.protected === true }
		};
	}
	if (raw.acltype === 'POSIX1E') {
		if (raw.flags !== undefined) throw new InputError('flags only exist on NFSv4 ACLs.');
		const entries = raw.entries.map((e, i) => posixEntry(e, i + 1));
		checkPosixShape(entries);
		// TrueNAS: "Default ACL entries are required in order to apply ACL recursively". Say so before asking it.
		if (recursive && !entries.some((e) => e.default)) {
			throw new InputError('To apply a POSIX ACL to everything inside, it needs default entries (what the items inside get). Add default entries first.');
		}
		return { path, recursive, acltype: 'POSIX1E', entries };
	}
	throw new InputError('acltype must be NFS4 or POSIX1E.');
}

/** What can't be done to an item of this type (null: nothing in the way): inheritance and default entries need a folder. */
export function checkForType(input: AclInput, type: string): void {
	if (type !== 'FILE' && type !== 'DIRECTORY') throw new InputError(type === 'SYMLINK' ? 'This is a shortcut. Remora does not follow those; change the thing it points to.' : 'Only files and folders can be changed.');
	const dir = type === 'DIRECTORY';
	if (input.recursive && !dir) throw new InputError('"Everything inside" only applies to a folder.');
	if (dir) return;
	if (input.acltype === 'POSIX1E') {
		if (input.entries.some((e) => e.default)) throw new InputError('Default entries only exist on folders.');
	} else if (input.entries.some((e) => e.flags.FILE_INHERIT || e.flags.DIRECTORY_INHERIT || e.flags.NO_PROPAGATE_INHERIT || e.flags.INHERIT_ONLY)) {
		throw new InputError('Inheritance only exists on folders; a file\'s entries cannot hand anything down.');
	}
}

const AUDIT_MAX = 420;

/** For the audit log: what the ACL becomes. Names and permission levels are not secrets, and "who opened this up?" is what the log is for. */
export function describeAclChange(input: AclInput): string {
	const entries = (input.entries as (Nfs4Ace | PosixAce)[]).map(describeAce).join('; ');
	const text = `ACL of ${input.path} (${input.acltype === 'NFS4' ? 'NFSv4' : 'POSIX'}, ${input.entries.length} ${input.entries.length === 1 ? 'entry' : 'entries'}${input.recursive ? ', everything inside' : ''}): ${entries}`;
	return text.length > AUDIT_MAX ? `${text.slice(0, AUDIT_MAX - 1)}…` : text;
}

/** An entry as setacl wants it. A named user or group goes by id when it has one, else by name. */
function toDacl(input: AclInput): unknown[] {
	const who = (e: { tag: string; id: number | null; who: string | null }) =>
		e.tag === 'USER' || e.tag === 'GROUP' ? (e.id !== null ? { id: e.id } : { who: e.who }) : {};
	if (input.acltype === 'NFS4') return input.entries.map((e) => ({ tag: e.tag, type: e.type, ...who(e), perms: e.perms, flags: e.flags }));
	return input.entries.map((e) => ({ tag: e.tag, ...who(e), perms: e.perms, default: e.default }));
}

export function setAcl(writer: Writer, actor: Actor, input: AclInput) {
	const params = {
		path: `/mnt${input.path}`,
		acltype: input.acltype,
		dacl: toDacl(input),
		...(input.acltype === 'NFS4' ? { nfs41_flags: input.flags } : {}),
		// canonicalize off: the order the user arranged is the order that is stored (NFSv4 entries are checked in order).
		options: { recursive: input.recursive, traverse: false, stripacl: false, canonicalize: false }
	};
	return writer.run(actor, 'filesystem.setacl', [params as never], describeAclChange(input));
}
