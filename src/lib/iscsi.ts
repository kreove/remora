/**
 * What the iSCSI page shows, and the rules for names and values that the forms and the server share (so a form can say
 * what is wrong before anything is sent and the server still re-checks it). Pure: no I/O.
 *
 * iSCSI on TrueNAS is a handful of objects that point at each other: a *target* (what a client logs in to) has one or more
 * *groups* (a portal it is offered on, optionally an initiator group allowed to log in and a CHAP credential), and one or
 * more *LUNs* (a link to an *extent*, the zvol or file that holds the data). Remora reads all of it and, for admins, edits it.
 */

export type AuthMethod = 'NONE' | 'CHAP' | 'CHAP_MUTUAL';
export const AUTH_METHODS: readonly AuthMethod[] = ['NONE', 'CHAP', 'CHAP_MUTUAL'];
export type DiscoveryAuth = AuthMethod;
export type ExtentType = 'DISK' | 'FILE';
export const BLOCK_SIZES = [512, 4096] as const;

export interface IscsiGroup {
	portal: number;
	/** Null: any initiator may log in. */
	initiator: number | null;
	authmethod: AuthMethod;
	/** The tag of a CHAP credential (iSCSI > Authorized access), null without CHAP. */
	auth: number | null;
}

export interface IscsiLun {
	/** The id of the link between the target and the extent (what is deleted to remove the LUN). */
	id: number;
	lunid: number;
	extent: number;
	extentName: string;
}

export interface IscsiTarget {
	id: number;
	name: string;
	/** What a client logs in to: the base name, a colon and the name. */
	iqn: string;
	alias: string | null;
	groups: IscsiGroup[];
	luns: IscsiLun[];
	/** How many sessions are connected to it right now. */
	sessions: number;
}

export interface IscsiExtent {
	id: number;
	name: string;
	type: ExtentType;
	/** The zvol (`zvol/tank/vm1`) or the file's path. */
	backing: string;
	/** The file's size in bytes (file extents only). */
	size: number | null;
	blocksize: number | null;
	ro: boolean;
	enabled: boolean;
	comment: string;
	/** What clients see the device as (a NAA identifier). Not secret. */
	naa: string | null;
	locked: boolean;
	/** The targets that present it, with the LUN number on each. */
	usedBy: Array<{ target: number; name: string; lunid: number; link: number }>;
}

export interface IscsiPortal {
	id: number;
	comment: string;
	tag: number | null;
	listen: Array<{ ip: string; port: number }>;
	/** The ids of the targets that are offered on it. */
	usedBy: number[];
}

export interface IscsiInitiatorGroup {
	id: number;
	comment: string;
	/** Names (IQNs) or addresses that may log in; empty = any. */
	initiators: string[];
	usedBy: number[];
}

/** A CHAP credential. The secrets are never read: TrueNAS would hand them back, Remora never selects them. */
export interface IscsiAuth {
	id: number;
	tag: number;
	user: string;
	peeruser: string;
	discovery: DiscoveryAuth;
	/** The ids of the targets whose groups use this credential's tag. */
	usedBy: number[];
}

export interface IscsiSession {
	target: string;
	targetId: number | null;
	initiator: string;
	address: string;
	alias: string | null;
}

export interface IscsiNote {
	tone: 'bad' | 'warn' | 'info';
	text: string;
}

export interface IscsiService {
	state: string;
	enabled: boolean;
}

export interface IscsiResponse {
	readAt: number;
	/** Null when TrueNAS could not be asked (see `problems`) or lists no such service. */
	service: IscsiService | null;
	basename: string | null;
	port: number | null;
	targets: IscsiTarget[];
	extents: IscsiExtent[];
	portals: IscsiPortal[];
	initiators: IscsiInitiatorGroup[];
	auth: IscsiAuth[];
	sessions: IscsiSession[];
	notes: IscsiNote[];
	/** Parts TrueNAS could not answer: nothing in the lists above can be taken as complete while this is not empty. */
	problems: string[];
}

/** What the forms need and the server re-reads before every change: the zvols that can become an extent and the addresses a portal may listen on. */
export interface IscsiChoices {
	/** `zvol/pool/name` -> what TrueNAS calls it. */
	disks: Record<string, string>;
	listen: string[];
}

// --- names and values ---------------------------------------------------------------------------------------------------------

export const MAX_TARGET_NAME = 120;
export const MAX_EXTENT_NAME = 64;
export const MAX_COMMENT = 120;
export const MAX_ALIAS = 120;
export const CHAP_SECRET_MIN = 12;
export const CHAP_SECRET_MAX = 16;

/** An IQN's name part: lowercase letters, digits, dot, dash and colon (what iSCSI allows). */
export function targetNameProblem(name: string): string | null {
	if (!name) return 'Give the target a name.';
	if (name.length > MAX_TARGET_NAME) return `At most ${MAX_TARGET_NAME} characters.`;
	if (!/^[a-z0-9][a-z0-9.:-]*$/.test(name)) return 'Use lowercase letters, digits, dots, dashes and colons, starting with a letter or digit.';
	return null;
}

export function extentNameProblem(name: string): string | null {
	if (!name) return 'Give the extent a name.';
	if (name.length > MAX_EXTENT_NAME) return `At most ${MAX_EXTENT_NAME} characters.`;
	if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(name)) return 'Use letters, digits, dots, dashes, colons and underscores, starting with a letter or digit.';
	return null;
}

/** A comment or alias: text without control characters. Empty is fine. */
export function textProblem(value: string, max: number): string | null {
	if (value.length > max) return `At most ${max} characters.`;
	if (/[\u0000-\u001f\u007f]/.test(value)) return 'No control characters.';
	return null;
}

export function chapUserProblem(user: string): string | null {
	if (!user) return 'Give the CHAP user a name.';
	if (user.length > 64) return 'At most 64 characters.';
	if (/[\s\u0000-\u001f\u007f]/.test(user)) return 'No spaces or control characters.';
	return null;
}

/** TrueNAS wants a CHAP secret of 12 to 16 characters. */
export function chapSecretProblem(secret: string): string | null {
	if (secret.length < CHAP_SECRET_MIN || secret.length > CHAP_SECRET_MAX) return `A CHAP secret is ${CHAP_SECRET_MIN} to ${CHAP_SECRET_MAX} characters.`;
	if (/[\s\u0000-\u001f\u007f]/.test(secret)) return 'No spaces or control characters.';
	return null;
}

/** An initiator is an IQN, an address, a network or a host name: one token, no spaces. */
export function initiatorEntryProblem(entry: string): string | null {
	if (!entry) return 'An entry is empty.';
	if (entry.length > 255) return 'An entry is longer than 255 characters.';
	if (!/^[A-Za-z0-9][A-Za-z0-9._:@\-/*?]*$/.test(entry)) return `"${entry.length > 40 ? `${entry.slice(0, 40)}…` : entry}" is not a name or address (no spaces; letters, digits and . : - / @ only).`;
	return null;
}

export function lunIdProblem(lunid: number): string | null {
	return Number.isInteger(lunid) && lunid >= 0 && lunid <= 1023 ? null : 'A LUN number is 0 to 1023.';
}

/** Where a file extent may live: inside a dataset under /mnt, never a pool's own folder and never a path that climbs out. */
export function extentPathProblem(path: string): string | null {
	if (!path.startsWith('/mnt/')) return 'The file must be under /mnt/<pool>/….';
	if (/[\u0000-\u001f\u007f]/.test(path)) return 'No control characters.';
	const parts = path.split('/').filter(Boolean);
	if (parts.some((p) => p === '.' || p === '..')) return 'No "." or ".." in the path.';
	if (parts.length < 4) return 'Put the file in a dataset below the pool, not in the pool\'s own folder.';
	if (parts.some((p) => p === '.system' || p.startsWith('ix-') || p === '.ix-apps')) return 'Not in a system folder.';
	if (path.endsWith('/')) return 'Give a file name, not a folder.';
	return null;
}

/** The IQN a client uses for a target. */
export function iqnOf(basename: string | null, name: string): string {
	return basename ? `${basename}:${name}` : name;
}

export function authLabel(g: Pick<IscsiGroup, 'authmethod' | 'auth'>): string {
	if (g.authmethod === 'NONE') return 'no password';
	return `${g.authmethod === 'CHAP' ? 'CHAP' : 'mutual CHAP'}${g.auth !== null ? ` (credential ${g.auth})` : ''}`;
}

// --- the folder picker for a file extent --------------------------------------------------------------------------------------

export interface BrowseFolder {
	name: string;
	path: string;
	/** A dataset's own folder (TrueNAS says it is a mount point). */
	dataset: boolean;
}

export interface BrowseResponse {
	path: string;
	folders: BrowseFolder[];
	/** More folders than are shown. */
	truncated: boolean;
}

export const MAX_BROWSE_FOLDERS = 500;

/** A folder the picker never shows or enters: hidden, system and app-internal folders. */
export const hiddenFolder = (name: string): boolean => name.startsWith('.') || name.startsWith('ix-');

/** Why a folder path can't be listed (it must be /mnt or a plain folder below it); null when it can. */
export function browsePathProblem(path: string): string | null {
	if (path === '/mnt') return null;
	if (!path.startsWith('/mnt/')) return 'Folders can only be browsed under /mnt.';
	if (/[\u0000-\u001f\u007f\\]/.test(path)) return 'Not a valid path.';
	const parts = path.slice(1).split('/');
	if (parts.length > 16) return 'That path is too deep.';
	if (parts.some((p) => p === '' || p === '.' || p === '..')) return 'Not a valid path.';
	if (parts.slice(1).some(hiddenFolder)) return 'Not a folder Remora shows.';
	return null;
}

/** The folder part of a full path, or null when there is none. */
export const parentOf = (path: string): string | null => (path === '/mnt' || !path.startsWith('/mnt/') ? null : path.slice(0, path.lastIndexOf('/')) || '/mnt');
