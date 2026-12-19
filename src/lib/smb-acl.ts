/**
 * The share-level permissions of an SMB share (TrueNAS's "Share permissions"; user's request 2026-12-20: "build the SMB share permissions").
 * They are a second gate on top of the folder's own permissions: a user needs both, and the stricter one wins. Pure rules, shared by the dialog and the server.
 *
 * An entry grants (ALLOWED) or refuses (DENIED) FULL, CHANGE or READ to one principal: a user or group, or a well-known SID such as Everyone (S-1-1-0).
 * TrueNAS can also report CUSTOM (someone edited the list by other means); Remora shows it but never sends it, so a list that still holds one can't be saved until it is replaced.
 */

export const SHARE_PERMS = ['FULL', 'CHANGE', 'READ'] as const;
export type SharePerm = (typeof SHARE_PERMS)[number];
export const ENTRY_TYPES = ['ALLOWED', 'DENIED'] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];

export const MAX_ENTRIES = 50;

export const EVERYONE_SID = 'S-1-1-0';
const WELL_KNOWN: Record<string, string> = {
	[EVERYONE_SID]: 'Everyone',
	'S-1-5-32-544': 'Administrators (built in)',
	'S-1-5-32-545': 'Users (built in)',
	'S-1-5-11': 'Authenticated users',
	'S-1-5-18': 'System',
	'S-1-3-0': 'Creator owner'
};

export const PERM_LABEL: Record<SharePerm | 'CUSTOM', string> = {
	FULL: 'Full control',
	CHANGE: 'Change',
	READ: 'Read',
	CUSTOM: 'Custom (set in TrueNAS)'
};

/** How an entry names its principal, as TrueNAS reports it (any of the three may be missing). */
export interface AclWho {
	sid: string | null;
	id: { type: 'USER' | 'GROUP'; id: number } | null;
	name: string | null;
}

export interface ShareAclEntry {
	perm: SharePerm | 'CUSTOM';
	type: EntryType;
	who: AclWho;
}

/**
 * What the dialog sends for one entry: the principal in exactly one way. An entry already on the share goes back the way TrueNAS named it (`sid`, else `id`);
 * a user or group picked by name is `user` or `group` and Remora looks its id up.
 */
export type WhoInput = { sid: string } | { id: { type: 'USER' | 'GROUP'; id: number } } | { user: string } | { group: string };

export interface EntryInput {
	perm: SharePerm;
	type: EntryType;
	who: WhoInput;
}

export const SID_PATTERN = /^S-1-\d+(-\d+)+$/;

/** A user or group name as a person would type it: not empty, no control characters, no longer than Windows allows. */
export function accountNameProblem(name: string): string | null {
	const n = name.trim();
	if (!n) return 'Give a user or group name.';
	if (n.length > 256) return 'A name is at most 256 characters.';
	if (/[\u0000-\u001f\u007f]/.test(n)) return 'A name must not hold control characters.';
	return null;
}

/** The text shown for a principal: its name, a well-known SID by its name, else the SID or the numeric id. */
export function whoLabel(who: AclWho): string {
	if (who.sid && WELL_KNOWN[who.sid]) return WELL_KNOWN[who.sid]!;
	if (who.name) return who.name;
	if (who.sid) return who.sid;
	if (who.id) return `${who.id.type === 'USER' ? 'user' : 'group'} ${who.id.id}`;
	return 'unknown';
}

/** The text for a request entry (a name or a SID), as the audit line and the dialog's preview write it. */
export function whoInputLabel(w: WhoInput): string {
	if ('sid' in w) return WELL_KNOWN[w.sid] ?? w.sid;
	if ('id' in w) return `${w.id.type === 'USER' ? 'user' : 'group'} ${w.id.id}`;
	if ('user' in w) return `user ${w.user}`;
	return `group ${w.group}`;
}

/** The key two entries share when they name the same principal (a SID wins; else the numeric id; else the name). */
export function whoKey(who: AclWho): string {
	if (who.sid) return `sid:${who.sid.toUpperCase()}`;
	if (who.id) return `${who.id.type}:${who.id.id}`;
	return `name:${(who.name ?? '').toLowerCase()}`;
}

/** The same for an entry read from TrueNAS, keyed to compare with a request entry after names are resolved. */
export function entryKey(e: { perm: string; type: string; who: AclWho }): string {
	return `${whoKey(e.who)}|${e.type}|${e.perm}`;
}

/**
 * The identity to send back for an entry already on the share: its SID if it has one, else its numeric id; null if it has neither. (`ae_who_str`, a plain name, is never sent: TrueNAS 27 answers
 * `'NoneType' object is not subscriptable` for it, seen on file02, so an entry that has only a name can't be sent back and has to be removed or replaced.)
 */
export function identityOf(who: AclWho): WhoInput | null {
	if (who.sid) return { sid: who.sid };
	if (who.id) return { id: who.id };
	return null;
}

export function permProblem(perm: unknown): string | null {
	return (SHARE_PERMS as readonly unknown[]).includes(perm) ? null : 'Pick Full control, Change or Read.';
}

/** Whether a list could lock everybody out: no entry allows anything, or Everyone is refused (a refusal beats a grant). */
export function locksEveryoneOut(entries: Array<{ type: EntryType; who: WhoInput | AclWho }>): boolean {
	const isEveryone = (w: WhoInput | AclWho) => ('sid' in w && typeof w.sid === 'string' ? w.sid === EVERYONE_SID : false);
	const denied = entries.some((e) => e.type === 'DENIED' && isEveryone(e.who));
	const allowed = entries.some((e) => e.type === 'ALLOWED');
	return denied || !allowed;
}

/** What the audit line says about the list: "allow Full control Everyone; deny Read user bob", cut to a sensible length. */
export function describeEntries(entries: Array<{ perm: string; type: string; who: string }>): string {
	const text = entries.map((e) => `${e.type === 'ALLOWED' ? 'allow' : 'deny'} ${e.perm} ${e.who}`).join('; ');
	return text.length > 420 ? `${text.slice(0, 417)}…` : text;
}
