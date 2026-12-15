/**
 * Several TrueNAS servers. One of them, the "primary", comes from the environment (TRUENAS_HOST and the keys beside it) and is what
 * every address without a server in it means, so bookmarks, probes and the sign-in flow keep working. The others are added by an
 * admin on the Servers page and live under `/s/<id>/…`. Pure helpers shared by the server and the browser.
 */

/** The id of the server from the environment. Fixed, so state kept per server (history, alert state) never moves with the host name. */
export const PRIMARY_ID = 'primary';

const ID = /^[a-z][a-z0-9-]{0,29}$/;
/** Ids that would be confusing as addresses or that mean something already. */
const RESERVED = new Set([PRIMARY_ID, 'all', 'new', 'api', 'auth', 'default']);

/** Whether `id` can be the id of an added server (lower case letters, digits and dashes, starting with a letter). */
export function validServerId(id: unknown): id is string {
	return typeof id === 'string' && ID.test(id) && !id.endsWith('-') && !RESERVED.has(id);
}

/**
 * Like `validServerId`, but `primary` is allowed too: a deployment that names no server of its own (no TRUENAS_HOST) lets the first server
 * added on the Servers page take the main place, and that server then has the id `primary` (so its history, writable list and Files
 * folder keep the names the main server always had).
 */
export function validStoredId(id: unknown, allowMain: boolean): id is string {
	return validServerId(id) || (allowMain && id === PRIMARY_ID);
}

/** An id suggested by a name: "NAS 2 (office)" → "nas-2-office". Empty when nothing usable is left. */
export function slugifyServerName(name: string): string {
	const slug = name
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.replace(/^[0-9-]+/, '')
		.slice(0, 30)
		.replace(/-+$/, '');
	return validServerId(slug) ? slug : '';
}

/**
 * Splits `/s/<id>/rest` into the server and the rest of the path. An address without a server comes back with `server: null`
 * (the primary). `/s/<id>` alone is that server's front page. An id that is not a possible id is left alone, so it simply
 * finds no page.
 */
export function splitServerPath(pathname: string): { server: string | null; path: string } {
	const m = /^\/s\/([^/]+)(\/.*)?$/.exec(pathname);
	if (!m || !(ID.test(m[1]!) || m[1] === PRIMARY_ID)) return { server: null, path: pathname };
	return { server: m[1]!, path: m[2] ?? '/' };
}

/** The address of `path` (which starts with "/") for a server. The primary, and no server at all, have no prefix. */
export function serverPath(server: string | null | undefined, path: string): string {
	if (!server || server === PRIMARY_ID) return path;
	return path === '/' ? `/s/${server}` : `/s/${server}${path}`;
}

/**
 * The address of `path` on a *named* server, with the prefix even for the primary (`/s/primary/zfs`). Use it for a link whose whole point is
 * to go to that server: an unprefixed address means "stay on the server I am on" to the navigation guard in the layout, so a plain
 * `/zfs` from another server's page would be sent back to that server instead of to the primary.
 */
export function serverLink(server: string, path: string): string {
	return path === '/' ? `/s/${server}` : `/s/${server}${path}`;
}

/** Which server a page address is for: the one in its `/s/<id>` prefix, else the primary. */
export function serverOfPath(pathname: string): string {
	return splitServerPath(pathname).server ?? PRIMARY_ID;
}

/** What the browser needs to know about a server (never a key). */
export interface ServerInfo {
	id: string;
	name: string;
	host: string;
	/** The main server: the one every address without `/s/<id>` means (id `primary`). */
	primary: boolean;
	/** The main server comes from the deployment (TRUENAS_HOST and the keys beside it), not from the Servers page: it can't be edited there. */
	fromDeployment: boolean;
}

import type { LinkState } from './live.ts';

/** One line of the Servers page: a server, how it is connected, and what is known of it (never a key). */
export interface ServerRow extends ServerInfo {
	state: LinkState;
	/** Why it is not connected, in a sentence. */
	problem: string | null;
	hostname: string | null;
	version: string | null;
	/** The pinned certificate fingerprint; empty when the certificate must chain to a trusted authority. */
	fingerprint: string;
	/** Whether a write key is set (the server from the environment: whether TRUENAS_WRITE_API_KEY is). */
	hasWriteKey: boolean;
	canWrite: boolean;
}

export interface ServersView {
	/** False when REMORA_SERVERS_FILE is not set: servers can't be added then. */
	configured: boolean;
	/** Why the servers file can't be used. */
	problem: string | null;
	max: number;
	/** The deployment names no server of its own and none added is the main one yet: the next one added can take that place. */
	mainOpen: boolean;
	/** The primary first. */
	servers: ServerRow[];
}

/**
 * Where to land when switching to another server from the page at `path` (without the server prefix): the same section, since a
 * deeper address (an app's install form, a snapshot's dataset) may not exist there.
 */
export function pathAfterSwitch(path: string): string {
	const top = `/${path.split('?')[0]!.split('#')[0]!.split('/')[1] ?? ''}`;
	return top;
}

export interface KeyReport {
	/** The TrueNAS user the key belongs to. */
	user: string;
	roles: string[];
	/** Roles that can change things (anything that is not a read role), listed so they can be seen. */
	risky: string[];
}

export interface ServerCheck {
	ok: boolean;
	/** Why the server could not be used, in a sentence; null when it can. */
	problem: string | null;
	hostname: string | null;
	version: string | null;
	/** The API versions the box serves, null when they could not be read. */
	apiVersions: string[] | null;
	/** Whether the API version Remora is pinned to is among them. */
	supportsPinned: boolean;
	read: KeyReport | null;
	write: KeyReport | null;
	warnings: string[];
}

export interface CertificateInfo {
	fingerprint256: string;
	/** SHA-1, the one TrueNAS lists its certificates by. */
	fingerprint?: string;
	subject: string;
	issuer: string;
	validFrom: string;
	validTo: string;
	selfSigned: boolean;
}

