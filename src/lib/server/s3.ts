/**
 * Turns TrueNAS's S3 answers into what the S3 page shows (`lib/s3.ts`) and works out what stands out. Read defensively: a missing field is a
 * missing value, never a crash. Only the fields named below are passed on, so a secret could not come out even if TrueNAS put one in an answer
 * (a test checks that).
 */
import { toEpochMs } from '../format.ts';
import type { AccountsResponse } from '../accounts.ts';
import { listenersOf, type S3Access, type S3Bucket, type S3Choices, type S3Grant, type S3Key, type S3Listener, type S3Note, type S3Response, type S3Service, type S3Settings } from '../s3.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const whole = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);

function toGrant(raw: unknown): S3Grant | null {
	const g = obj(raw);
	const type = g.principal_type;
	const access = g.access;
	if (type !== 'USER' && type !== 'GROUP' && type !== 'EVERYONE') return null;
	if (access !== 'READONLY' && access !== 'WRITEONLY' && access !== 'READWRITE' && access !== 'DENY') return null;
	return { type, xid: type === 'EVERYONE' ? null : whole(g.xid), name: type === 'EVERYONE' ? '' : (text(g.name) ?? ''), access: access as S3Access };
}
const toGrants = (raw: unknown): S3Grant[] => arr(raw).map(toGrant).filter((g): g is S3Grant => g !== null);

export function toS3Service(rows: unknown): S3Service | null {
	const row = arr(rows).map(obj).find((r) => r.service === 's3');
	return row ? { state: text(row.state) ?? 'UNKNOWN', enabled: row.enable === true } : null;
}

export function toS3Settings(raw: unknown): S3Settings | null {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	const c = raw as Obj;
	const listeners: S3Listener[] = arr(c.listeners)
		.map(obj)
		.filter((l) => text(l.address))
		.map((l) => ({ address: text(l.address)!, port: whole(l.port) ?? 9000, tls: l.tls === true }));
	return { listeners, certificate: whole(c.certificate), region: text(c.region) ?? '', managedRoot: text(c.managed_root_dataset), globalGrants: toGrants(c.global_grants) };
}

export function toS3Bucket(raw: unknown): S3Bucket | null {
	const b = obj(raw);
	const id = whole(b.id);
	const name = text(b.name);
	if (id === null || !name) return null;
	return {
		id,
		name,
		dataset: text(b.dataset) ?? '',
		layout: b.layout === 'DATASET' ? 'DATASET' : 'BUCKET',
		enabled: b.enabled !== false,
		locked: b.locked === true,
		owner: text(b.owner) ?? '',
		grants: toGrants(b.grants),
		versioning: text(b.versioning) ?? 'OFF',
		objectLock: b.object_lock === true
	};
}

export function toS3Key(raw: unknown): S3Key | null {
	const k = obj(raw);
	const id = whole(k.id);
	if (id === null) return null;
	return {
		id,
		name: text(k.name) ?? `key ${id}`,
		username: text(k.username),
		accessKey: text(k.access_key) ?? '',
		enabled: k.enabled !== false,
		status: text(k.status) ?? (k.enabled === false ? 'DISABLED' : 'ENABLED'),
		expiresAt: toEpochMs(k.expires_at),
		createdAt: toEpochMs(k.created_at),
		lastUsedAt: toEpochMs(k.last_used_at),
		manageBuckets: k.manage_buckets === true
	};
}

export interface S3Raw {
	service: unknown;
	config: unknown;
	buckets: unknown;
	keys: unknown;
	problems: string[];
	now: number;
}

export function toS3(raw: S3Raw): S3Response {
	const res: Omit<S3Response, 'notes'> = {
		readAt: raw.now,
		service: toS3Service(raw.service),
		settings: toS3Settings(raw.config),
		buckets: arr(raw.buckets)
			.map(toS3Bucket)
			.filter((b): b is S3Bucket => b !== null)
			.sort((a, b) => a.name.localeCompare(b.name)),
		keys: arr(raw.keys)
			.map(toS3Key)
			.filter((k): k is S3Key => k !== null)
			.sort((a, b) => a.name.localeCompare(b.name)),
		problems: raw.problems
	};
	return { ...res, notes: s3Notes(res) };
}

const DAY = 86_400_000;

export function s3Notes(s: Omit<S3Response, 'notes'>): S3Note[] {
	const notes: S3Note[] = [];
	const running = s.service?.state === 'RUNNING';
	const inUse = s.buckets.length > 0 || running;
	if (s.service && !running && s.buckets.length) notes.push({ tone: 'warn', text: `The S3 service is stopped, so the ${s.buckets.length === 1 ? 'bucket is' : `${s.buckets.length} buckets are`} not being served.` });
	if (s.service && running && !s.service.enabled) notes.push({ tone: 'warn', text: 'The S3 service is running but will not start at boot.' });
	if (s.service && !running && s.service.enabled) notes.push({ tone: 'warn', text: 'The S3 service is set to start at boot but is stopped.' });
	if (inUse && s.settings && listenersOf(s.settings).some((l) => !l.tls)) notes.push({ tone: 'warn', text: 'The service accepts plain HTTP, so objects travel unencrypted. Turn TLS on under Service settings unless the network is closed.' });
	for (const b of s.buckets) {
		if (!b.enabled) notes.push({ tone: 'info', text: `Bucket ${b.name} is switched off.` });
		if (b.locked) notes.push({ tone: 'bad', text: `Bucket ${b.name} is on a locked dataset.` });
		if (b.grants.some((g) => g.type === 'EVERYONE' && (g.access === 'READWRITE' || g.access === 'WRITEONLY'))) notes.push({ tone: 'warn', text: `Every access key on this server can write to bucket ${b.name}.` });
	}
	for (const k of s.keys) {
		if (k.status === 'SECRET_LOST') notes.push({ tone: 'bad', text: `Access key ${k.name} lost its secret in a configuration restore: rotate it.` });
		else if (k.status === 'USER_MISSING') notes.push({ tone: 'warn', text: `Access key ${k.name} belongs to an account that no longer exists.` });
		else if (k.status === 'EXPIRED') notes.push({ tone: 'warn', text: `Access key ${k.name} has expired.` });
		else if (k.status === 'ENABLED' && k.expiresAt !== null && k.expiresAt - s.readAt < 30 * DAY) notes.push({ tone: 'warn', text: `Access key ${k.name} expires within 30 days.` });
		if (k.manageBuckets) notes.push({ tone: 'info', text: `Access key ${k.name} may create and delete buckets over S3.` });
	}
	if (s.buckets.length && s.keys.length === 0) notes.push({ tone: 'info', text: 'There is no access key, so no client can sign in to a bucket yet.' });
	return notes;
}

// --- which accounts may be picked ----------------------------------------------------------------------------------------------

type Account = AccountsResponse['users'][number];

/** An account that may own a bucket or be granted access: not root and not a built-in system account. */
export const canOwnBucket = (u: Pick<Account, 'uid' | 'builtin'>): boolean => u.uid !== 0 && !u.builtin;

/**
 * An account an access key may be made for: not root, not a system account and not one with TrueNAS admin roles or sudo, because the service runs
 * the key's requests as that account and Remora shows the secret to whoever makes the key. Directory accounts count (TrueNAS marks every one of
 * them immutable, so that only disqualifies a local account).
 */
export const canHoldKey = (u: Pick<Account, 'uid' | 'builtin' | 'local' | 'roles' | 'sudoCommands' | 'sudoNoPasswd' | 'immutable'>): boolean =>
	u.uid !== 0 && !u.builtin && !(u.local && u.immutable) && u.roles.length === 0 && u.sudoCommands.length === 0 && u.sudoNoPasswd.length === 0;

export function toS3Choices(addresses: unknown, certificates: unknown, accounts: AccountsResponse): S3Choices {
	const sorted = (names: string[]) => [...new Set(names)].sort((a, b) => a.localeCompare(b));
	return {
		addresses: Object.keys(obj(addresses)),
		certificates: arr(certificates)
			.map(obj)
			.filter((c) => whole(c.id) !== null && text(c.name) && c.cert_type === 'CERTIFICATE' && c.cert_type_CSR !== true)
			.map((c) => ({ id: whole(c.id)!, name: text(c.name)! })),
		users: sorted(accounts.users.filter(canOwnBucket).map((u) => u.username)),
		keyUsers: sorted(accounts.users.filter(canHoldKey).map((u) => u.username)),
		groups: sorted(accounts.groups.filter((g) => !g.builtin).map((g) => g.name))
	};
}
