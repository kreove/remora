/**
 * Access control lists as the ACL editor and the server both see them. Pure functions, no I/O.
 *
 * TrueNAS has two kinds: NFSv4 ACLs (datasets with `acltype NFSV4`, the SMB-style ones: 14 permission
 * bits and 5 inheritance flags per entry, entries are checked in order) and POSIX.1e ACLs (datasets with
 * `acltype POSIX`: read/write/execute per entry, plus "default" entries a folder hands to new items).
 * Remora reads them with `simplified: false`, so every entry carries all its bits explicitly.
 */

export const NFS4_PERMS = [
	'READ_DATA',
	'WRITE_DATA',
	'APPEND_DATA',
	'READ_NAMED_ATTRS',
	'WRITE_NAMED_ATTRS',
	'EXECUTE',
	'DELETE_CHILD',
	'READ_ATTRIBUTES',
	'WRITE_ATTRIBUTES',
	'DELETE',
	'READ_ACL',
	'WRITE_ACL',
	'WRITE_OWNER',
	'SYNCHRONIZE'
] as const;
export type Nfs4Perm = (typeof NFS4_PERMS)[number];

export const NFS4_PERM_LABELS: Record<Nfs4Perm, string> = {
	READ_DATA: 'Read data / list folder',
	WRITE_DATA: 'Write data / create files',
	APPEND_DATA: 'Append data / create folders',
	READ_NAMED_ATTRS: 'Read named attributes',
	WRITE_NAMED_ATTRS: 'Write named attributes',
	EXECUTE: 'Execute / traverse',
	DELETE_CHILD: 'Delete items inside',
	READ_ATTRIBUTES: 'Read attributes',
	WRITE_ATTRIBUTES: 'Write attributes',
	DELETE: 'Delete this item',
	READ_ACL: 'Read the ACL',
	WRITE_ACL: 'Change the ACL',
	WRITE_OWNER: 'Take ownership',
	SYNCHRONIZE: 'Synchronize'
};

export const NFS4_FLAGS = ['FILE_INHERIT', 'DIRECTORY_INHERIT', 'NO_PROPAGATE_INHERIT', 'INHERIT_ONLY', 'INHERITED'] as const;
export type Nfs4Flag = (typeof NFS4_FLAGS)[number];

export const NFS4_FLAG_LABELS: Record<Nfs4Flag, string> = {
	FILE_INHERIT: 'Files inherit this',
	DIRECTORY_INHERIT: 'Folders inherit this',
	NO_PROPAGATE_INHERIT: 'Only direct children inherit',
	INHERIT_ONLY: 'Inherit only (not this item)',
	INHERITED: 'Was inherited'
};

export const NFS4_TAGS = ['owner@', 'group@', 'everyone@', 'USER', 'GROUP'] as const;
export type Nfs4Tag = (typeof NFS4_TAGS)[number];

export const POSIX_TAGS = ['USER_OBJ', 'GROUP_OBJ', 'OTHER', 'MASK', 'USER', 'GROUP'] as const;
export type PosixTag = (typeof POSIX_TAGS)[number];

export const POSIX_TAG_LABELS: Record<PosixTag, string> = {
	USER_OBJ: 'Owner',
	GROUP_OBJ: 'Owning group',
	OTHER: 'Everyone else',
	MASK: 'Mask (limits named entries)',
	USER: 'User',
	GROUP: 'Group'
};

export const NFS4_TAG_LABELS: Record<Nfs4Tag, string> = {
	'owner@': 'Owner',
	'group@': 'Owning group',
	'everyone@': 'Everyone',
	USER: 'User',
	GROUP: 'Group'
};

export interface Nfs4Ace {
	tag: Nfs4Tag;
	type: 'ALLOW' | 'DENY';
	/** The uid or gid of a USER or GROUP entry; null for owner@, group@, everyone@ and for a name not looked up yet. */
	id: number | null;
	/** The name of a USER or GROUP entry (TrueNAS also shows the owner's and group's names on owner@ and group@). */
	who: string | null;
	perms: Record<Nfs4Perm, boolean>;
	flags: Record<Nfs4Flag, boolean>;
}

export interface PosixAce {
	tag: PosixTag;
	id: number | null;
	who: string | null;
	perms: { READ: boolean; WRITE: boolean; EXECUTE: boolean };
	/** A default entry: what new items inside a folder start with. */
	default: boolean;
}

export type AclDoc =
	| { acltype: 'NFS4'; trivial: boolean; entries: Nfs4Ace[]; flags: { autoinherit: boolean; protected: boolean } }
	| { acltype: 'POSIX1E'; trivial: boolean; entries: PosixAce[] }
	| { acltype: 'DISABLED' };

const asBool = (v: unknown): boolean => v === true;
const asId = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
const asName = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

function nfs4Entry(raw: Record<string, unknown>): Nfs4Ace | null {
	const tag = raw.tag as Nfs4Tag;
	if (!NFS4_TAGS.includes(tag)) return null;
	const perms = (raw.perms ?? {}) as Record<string, unknown>;
	const flags = (raw.flags ?? {}) as Record<string, unknown>;
	return {
		tag,
		type: raw.type === 'DENY' ? 'DENY' : 'ALLOW',
		id: asId(raw.id),
		who: asName(raw.who),
		perms: Object.fromEntries(NFS4_PERMS.map((p) => [p, asBool(perms[p])])) as Record<Nfs4Perm, boolean>,
		flags: Object.fromEntries(NFS4_FLAGS.map((f) => [f, asBool(flags[f])])) as Record<Nfs4Flag, boolean>
	};
}

function posixEntry(raw: Record<string, unknown>): PosixAce | null {
	const tag = raw.tag as PosixTag;
	if (!POSIX_TAGS.includes(tag)) return null;
	const perms = (raw.perms ?? {}) as Record<string, unknown>;
	return {
		tag,
		id: asId(raw.id),
		who: asName(raw.who),
		perms: { READ: asBool(perms.READ), WRITE: asBool(perms.WRITE), EXECUTE: asBool(perms.EXECUTE) },
		default: asBool(raw.default)
	};
}

/** The result of `filesystem.getacl` (called with simplified: false) as an AclDoc. Unknown entries are left out. */
export function normalizeAcl(raw: unknown): AclDoc {
	const r = (raw ?? {}) as Record<string, unknown>;
	const list = Array.isArray(r.acl) ? (r.acl as Record<string, unknown>[]) : [];
	if (r.acltype === 'NFS4') {
		const flags = (r.aclflags ?? {}) as Record<string, unknown>;
		return {
			acltype: 'NFS4',
			trivial: asBool(r.trivial),
			entries: list.map(nfs4Entry).filter((e): e is Nfs4Ace => e !== null),
			flags: { autoinherit: asBool(flags.autoinherit), protected: asBool(flags.protected) }
		};
	}
	if (r.acltype === 'POSIX1E') {
		return { acltype: 'POSIX1E', trivial: asBool(r.trivial), entries: list.map(posixEntry).filter((e): e is PosixAce => e !== null) };
	}
	return { acltype: 'DISABLED' };
}

const only = (names: readonly Nfs4Perm[]): Record<Nfs4Perm, boolean> => Object.fromEntries(NFS4_PERMS.map((p) => [p, names.includes(p)])) as Record<Nfs4Perm, boolean>;

/** Shortcuts for the permission checkboxes. "Full control" and "Modify" are what TrueNAS's own labels mean. */
export const NFS4_PRESETS: { name: string; perms: Record<Nfs4Perm, boolean> }[] = [
	{ name: 'Full control', perms: only(NFS4_PERMS) },
	{ name: 'Modify', perms: only(NFS4_PERMS.filter((p) => p !== 'WRITE_ACL' && p !== 'WRITE_OWNER')) },
	{ name: 'Read', perms: only(['READ_DATA', 'READ_NAMED_ATTRS', 'EXECUTE', 'READ_ATTRIBUTES', 'READ_ACL', 'SYNCHRONIZE']) },
	{ name: 'Traverse', perms: only(['EXECUTE', 'READ_ATTRIBUTES', 'SYNCHRONIZE']) }
];

/** The preset these permissions equal, or "Custom" (or "None" when nothing is set). */
export function permsLabel(perms: Record<Nfs4Perm, boolean>): string {
	if (NFS4_PERMS.every((p) => !perms[p])) return 'None';
	return NFS4_PRESETS.find((preset) => NFS4_PERMS.every((p) => preset.perms[p] === perms[p]))?.name ?? 'Custom';
}

/** "everyone@", "user nfs_user", "group 1000": who an entry is about. */
export function aceSubject(ace: { tag: string; id: number | null; who: string | null }): string {
	if (ace.tag === 'USER' || ace.tag === 'GROUP') {
		const kind = ace.tag === 'USER' ? 'user' : 'group';
		return ace.who && ace.id !== null ? `${kind} ${ace.who} (${ace.id})` : `${kind} ${ace.who ?? ace.id ?? '?'}`;
	}
	return ace.tag.toLowerCase();
}

function rwx(p: { READ: boolean; WRITE: boolean; EXECUTE: boolean }): string {
	return `${p.READ ? 'r' : '-'}${p.WRITE ? 'w' : '-'}${p.EXECUTE ? 'x' : '-'}`;
}

/** One entry in a line, for the audit log and the confirmation text. */
export function describeAce(ace: Nfs4Ace | PosixAce): string {
	if ('type' in ace) return `${ace.type === 'DENY' ? 'deny' : 'allow'} ${aceSubject(ace)} ${permsLabel(ace.perms).toLowerCase()}`;
	return `${ace.default ? 'default ' : ''}${aceSubject(ace)} ${rwx(ace.perms)}`;
}

/** Names as ACLs see them: local, DOMAIN\name or name@domain, and AD groups often have spaces ("AD\domain users"). */
export const ACL_NAME = /^[A-Za-z0-9_]([A-Za-z0-9_.@\\ -]{0,62}[A-Za-z0-9_.$])?$/;
