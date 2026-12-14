/**
 * What the S3 page shows, and the rules for names and values that the forms and the server share. Pure: no I/O.
 *
 * This is TrueNAS 27's own S3 service. A *bucket* is a ZFS dataset served over S3; its *owner* is a TrueNAS account, and *grants* say which other
 * users and groups may use it. A client signs its requests with an *access key*, which belongs to a TrueNAS account: the service runs the requests
 * as that account.
 *
 * Not handled, on purpose: versioning, object lock, snapshot versions, auditing and storage tiers (licensed or one-way), recovering a removed
 * bucket, global grants, and the root dataset for buckets that clients create themselves.
 */

export type S3Access = 'READONLY' | 'WRITEONLY' | 'READWRITE' | 'DENY';
export type S3PrincipalType = 'USER' | 'GROUP' | 'EVERYONE';
export type S3Layout = 'BUCKET' | 'DATASET';

export const S3_ACCESS: ReadonlyArray<{ value: S3Access; label: string }> = [
	{ value: 'READWRITE', label: 'Read and write' },
	{ value: 'READONLY', label: 'Read only' },
	{ value: 'WRITEONLY', label: 'Write only' },
	{ value: 'DENY', label: 'Deny everything' }
];
export const accessLabel = (a: string): string => S3_ACCESS.find((x) => x.value === a)?.label ?? a;

export interface S3Grant {
	type: S3PrincipalType;
	/** The user's uid or the group's gid; null for everyone. */
	xid: number | null;
	/** The account or group name; empty for everyone, or when TrueNAS can't resolve the id. */
	name: string;
	access: S3Access;
}

/** A grant as the form sends it: a name to look up, or (to keep one that is already on the bucket) its id. */
export interface S3GrantInput {
	type: S3PrincipalType;
	name: string;
	xid: number | null;
	access: S3Access;
}

export interface S3Bucket {
	id: number;
	name: string;
	/** `pool/path`. */
	dataset: string;
	layout: S3Layout;
	enabled: boolean;
	/** The dataset is locked (encrypted and not unlocked). */
	locked: boolean;
	owner: string;
	grants: S3Grant[];
	versioning: string;
	objectLock: boolean;
}

export interface S3Key {
	id: number;
	name: string;
	/** Null when the account no longer exists. */
	username: string | null;
	/** The access key id (not the secret). */
	accessKey: string;
	enabled: boolean;
	/** ENABLED, DISABLED, EXPIRED, USER_MISSING or SECRET_LOST. */
	status: string;
	expiresAt: number | null;
	createdAt: number | null;
	lastUsedAt: number | null;
	/** May create and delete buckets over the S3 protocol. */
	manageBuckets: boolean;
}

export interface S3Listener {
	address: string;
	port: number;
	tls: boolean;
}

export interface S3Settings {
	/** Empty: every address, port 9000, no TLS. */
	listeners: S3Listener[];
	/** The certificate TLS listeners serve; null: the one TrueNAS's web interface uses. */
	certificate: number | null;
	region: string;
	/** Where buckets made by clients (and by the create form, when no dataset is given) land; null: not set. */
	managedRoot: string | null;
	globalGrants: S3Grant[];
}

export interface S3Note {
	tone: 'bad' | 'warn' | 'info';
	text: string;
}

export interface S3Service {
	state: string;
	enabled: boolean;
}

export interface S3Response {
	readAt: number;
	/** Null when TrueNAS could not be asked (see `problems`) or lists no such service. */
	service: S3Service | null;
	settings: S3Settings | null;
	buckets: S3Bucket[];
	keys: S3Key[];
	notes: S3Note[];
	problems: string[];
}

export interface S3Choices {
	/** The addresses a listener may name (static ones, loopbacks and the wildcards). */
	addresses: string[];
	certificates: Array<{ id: number; name: string }>;
	/** Accounts that may own a bucket or be granted access. */
	users: string[];
	/** Accounts an access key may be made for (no administrators, no system accounts). */
	keyUsers: string[];
	groups: string[];
}

export const DEFAULT_S3_PORT = 9000;
export const MAX_LISTENERS = 8;
export const MAX_GRANTS = 50;

/** What the service listens on, as text, with the default spelled out. */
export function listenersOf(settings: S3Settings): S3Listener[] {
	return settings.listeners.length ? settings.listeners : [{ address: '0.0.0.0', port: DEFAULT_S3_PORT, tls: false }];
}

export function bucketNameProblem(name: string): string | null {
	if (name.length < 3 || name.length > 63) return 'A bucket name is 3 to 63 characters.';
	if (!/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(name)) return 'Use lowercase letters, digits, dots and hyphens, starting and ending with a letter or digit.';
	if (name.includes('..')) return 'No two dots in a row.';
	if (/^\d{1,3}(\.\d{1,3}){3}$/.test(name)) return 'A bucket name can not look like an IP address.';
	return null;
}

/** A dataset for a bucket: `pool/name` or deeper, never a system dataset. */
export function bucketDatasetProblem(path: string): string | null {
	const parts = path.split('/');
	if (parts.length < 2) return 'Give a dataset below a pool, like tank/s3/backups (never a whole pool).';
	if (path.length > 200 || parts.some((p) => !/^[A-Za-z0-9_.:-]([A-Za-z0-9_.: -]*[A-Za-z0-9_.:-])?$/.test(p) || p === '.' || p === '..')) return 'That is not a dataset name.';
	if (parts.some((p, i) => i > 0 && (p === '.system' || p.startsWith('ix-') || p.startsWith('.')))) return 'System datasets can not hold a bucket.';
	return null;
}

export function accessKeyNameProblem(name: string): string | null {
	if (!name) return 'Give the key a name.';
	if (name.length > 200) return 'The name is too long (200 characters at most).';
	if (/[\u0000-\u001f\u007f]/.test(name)) return 'The name can not hold control characters.';
	return null;
}

export function regionProblem(region: string): string | null {
	if (region.length > 63 || !/^[a-z0-9-]*$/.test(region)) return 'A region is lowercase letters, digits and hyphens (like us-east-1), 63 at most, or empty.';
	return null;
}

/** Ports TrueNAS's own web interface and SSH use: listening there could take the NAS's management away. */
const RESERVED_PORTS = new Set([22, 80, 443]);

export function listenersProblem(listeners: readonly S3Listener[], addresses: readonly string[]): string | null {
	if (listeners.length > MAX_LISTENERS) return `At most ${MAX_LISTENERS} addresses.`;
	const seen = new Set<string>();
	for (const l of listeners) {
		if (!addresses.includes(l.address)) return `${l.address || 'An empty address'} is not an address TrueNAS offers.`;
		if (!Number.isInteger(l.port) || l.port < 1 || l.port > 65535) return 'A port is a number from 1 to 65535.';
		if (RESERVED_PORTS.has(l.port)) return `Port ${l.port} belongs to TrueNAS's web interface or SSH.`;
		const key = `${l.address}:${l.port}`;
		if (seen.has(key)) return `${key} is listed twice.`;
		seen.add(key);
	}
	return null;
}

/** An expiry date from the form (YYYY-MM-DD, the key stops at the end of that day, UTC), or null when it is not one. */
export function expiryOf(date: string): number | null {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
	const at = Date.parse(`${date}T23:59:59Z`);
	return Number.isFinite(at) && new Date(at).toISOString().startsWith(date) ? at : null;
}

/** Why the access list of the form can't be sent. */
export function grantsProblem(grants: readonly S3GrantInput[]): string | null {
	if (grants.length > MAX_GRANTS) return `At most ${MAX_GRANTS} entries.`;
	const seen = new Set<string>();
	for (const g of grants) {
		if (g.type !== 'EVERYONE' && !g.name && g.xid === null) return 'Pick a user or group for every entry.';
		const key = g.type === 'EVERYONE' ? 'EVERYONE' : `${g.type}:${g.name || g.xid}`;
		if (seen.has(key)) return g.type === 'EVERYONE' ? 'Everyone is listed twice.' : `${g.name || g.xid} is listed twice.`;
		seen.add(key);
	}
	return null;
}
