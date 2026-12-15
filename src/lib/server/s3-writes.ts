/**
 * Changing TrueNAS 27's S3 service (user's OK 2026-12-15: buckets, access keys, start/stop and the service's listen settings; start and stop go
 * through the service controls). Buckets and keys give network access to data, so:
 *
 * - Everything is checked against a freshly read picture (`hub.s3()`, the accounts, the datasets); a part that could not be read stops the change.
 * - A bucket is made on a new dataset below a filesystem (layout BUCKET), or serves an existing one read-only (layout DATASET); never a pool, a system
 *   dataset, a locked one, or one that overlaps another bucket's.
 * - An access key is made only for an ordinary account (`canHoldKey`: not root, built-in or an administrator), and only such a key can be switched on,
 *   extended or rotated. TrueNAS generates the key id and the secret; Remora never sends one. The secret goes to the browser that asked, once: it is
 *   never stored, logged or audited.
 * - `manage_buckets` is never sent, and a key that has it (set in TrueNAS) can't be rotated here.
 * - Removing a bucket sends only its id: TrueNAS keeps the dataset and every object. Removing or rotating needs the name typed again.
 * - Settings: only the listeners, the certificate and the region. A change that restarts a running service needs `acceptRestart`.
 *
 * Never sent: versioning, object lock, snapshot versions, audit, permissions model, object ownership, ETag mode, global grants, the managed root
 * dataset, reactor threads, log level. `sharing.s3.recover` and `force_disable_versioning` are not listed.
 */
import type { S3GrantParam } from '../api/extra.ts';
import type { AccountsResponse } from '../accounts.ts';
import {
	accessKeyNameProblem,
	bucketDatasetProblem,
	bucketNameProblem,
	expiryOf,
	grantsProblem,
	listenersProblem,
	regionProblem,
	type S3Access,
	type S3Bucket,
	type S3Choices,
	type S3Grant,
	type S3GrantInput,
	type S3Key,
	type S3Layout,
	type S3Listener,
	type S3PrincipalType,
	type S3Response
} from '../s3.ts';
import { canHoldKey } from './s3.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export type S3Input =
	| { action: 'bucket-create'; name: string; layout: S3Layout; dataset: string; owner: string; grants: S3GrantInput[]; enabled: boolean }
	| { action: 'bucket-update'; id: number; owner?: string; grants?: S3GrantInput[]; enabled?: boolean }
	| { action: 'bucket-delete'; id: number; confirm: string }
	| { action: 'key-create'; name: string; username: string; expires: string }
	| { action: 'key-update'; id: number; name?: string; enabled?: boolean; expires?: string }
	| { action: 'key-rotate'; id: number; confirm: string }
	| { action: 'key-delete'; id: number; confirm: string }
	| { action: 'settings'; listeners: S3Listener[]; certificate: number | null; region: string; acceptRestart: boolean };

export type S3Action = S3Input['action'];

const KEYS: Record<S3Action, readonly string[]> = {
	'bucket-create': ['name', 'layout', 'dataset', 'owner', 'grants', 'enabled'],
	'bucket-update': ['id', 'owner', 'grants', 'enabled'],
	'bucket-delete': ['id', 'confirm'],
	'key-create': ['name', 'username', 'expires'],
	'key-update': ['id', 'name', 'enabled', 'expires'],
	'key-rotate': ['id', 'confirm'],
	'key-delete': ['id', 'confirm'],
	settings: ['listeners', 'certificate', 'region', 'acceptRestart']
};

function id(v: unknown): number {
	if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new InputError('id must be a whole number.');
	return v;
}
function str(v: unknown, what: string, required = false): string {
	if (v === undefined || v === null) {
		if (required) throw new InputError(`${what} is required.`);
		return '';
	}
	if (typeof v !== 'string') throw new InputError(`${what} must be text.`);
	const t = v.trim();
	if (required && !t) throw new InputError(`${what} is required.`);
	return t;
}
function bool(v: unknown, what: string, fallback?: boolean): boolean {
	if (v === undefined && fallback !== undefined) return fallback;
	if (typeof v !== 'boolean') throw new InputError(`${what} must be true or false.`);
	return v;
}

function only(raw: unknown, keys: readonly string[], what: string): Record<string, unknown> {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError(`Expected ${what}.`);
	const extra = Object.keys(raw).filter((k) => !keys.includes(k));
	if (extra.length) throw new InputError(`Not accepted here: ${extra.join(', ')}.`);
	return raw as Record<string, unknown>;
}

function parseGrants(v: unknown): S3GrantInput[] {
	if (!Array.isArray(v)) throw new InputError('grants must be a list.');
	return v.map((item) => {
		const g = only(item, ['type', 'name', 'xid', 'access'], 'a grant');
		const type = g.type;
		const access = g.access;
		if (type !== 'USER' && type !== 'GROUP' && type !== 'EVERYONE') throw new InputError('A grant is for a user, a group or everyone.');
		if (access !== 'READONLY' && access !== 'WRITEONLY' && access !== 'READWRITE' && access !== 'DENY') throw new InputError('Unknown access level.');
		const xid = g.xid === undefined || g.xid === null ? null : id(g.xid);
		return { type: type as S3PrincipalType, name: type === 'EVERYONE' ? '' : str(g.name, 'name'), xid: type === 'EVERYONE' ? null : xid, access: access as S3Access };
	});
}

function parseListeners(v: unknown): S3Listener[] {
	if (!Array.isArray(v)) throw new InputError('listeners must be a list.');
	return v.map((item) => {
		const l = only(item, ['address', 'port', 'tls'], 'a listener');
		if (typeof l.port !== 'number' || !Number.isSafeInteger(l.port)) throw new InputError('The port must be a whole number.');
		return { address: str(l.address, 'address', true), port: l.port, tls: bool(l.tls, 'tls') };
	});
}

/** Takes the browser's JSON and nothing the action does not know: every other key is refused, so no field can be slipped in. */
export function parseS3Input(raw: unknown): S3Input {
	const action = raw && typeof raw === 'object' ? (raw as { action?: unknown }).action : undefined;
	if (typeof action !== 'string' || !Object.hasOwn(KEYS, action)) throw new InputError('Unknown S3 action.');
	const a = action as S3Action;
	const body = only(raw, ['action', ...KEYS[a]], 'a JSON object');
	switch (a) {
		case 'bucket-create': {
			const layout = body.layout;
			if (layout !== 'BUCKET' && layout !== 'DATASET') throw new InputError('The layout must be BUCKET or DATASET.');
			return { action: a, name: str(body.name, 'name', true), layout, dataset: str(body.dataset, 'dataset'), owner: str(body.owner, 'owner', true), grants: parseGrants(body.grants ?? []), enabled: bool(body.enabled, 'enabled', true) };
		}
		case 'bucket-update':
			return {
				action: a,
				id: id(body.id),
				...(body.owner !== undefined ? { owner: str(body.owner, 'owner', true) } : {}),
				...(body.grants !== undefined ? { grants: parseGrants(body.grants) } : {}),
				...(body.enabled !== undefined ? { enabled: bool(body.enabled, 'enabled') } : {})
			};
		case 'key-create':
			return { action: a, name: str(body.name, 'name', true), username: str(body.username, 'username', true), expires: str(body.expires, 'expires') };
		case 'key-update':
			return {
				action: a,
				id: id(body.id),
				...(body.name !== undefined ? { name: str(body.name, 'name', true) } : {}),
				...(body.enabled !== undefined ? { enabled: bool(body.enabled, 'enabled') } : {}),
				...(body.expires !== undefined ? { expires: str(body.expires, 'expires') } : {})
			};
		case 'bucket-delete':
		case 'key-rotate':
		case 'key-delete':
			return { action: a, id: id(body.id), confirm: str(body.confirm, 'confirm') };
		case 'settings': {
			const certificate = body.certificate === undefined || body.certificate === null ? null : id(body.certificate);
			return { action: a, listeners: parseListeners(body.listeners), certificate, region: str(body.region, 'region'), acceptRestart: bool(body.acceptRestart, 'acceptRestart', false) };
		}
	}
}

/** What the checks need besides the S3 picture. */
export interface S3Context {
	accounts: AccountsResponse;
	choices: S3Choices;
	/** Which of the datasets the change names exist (only asked for a new bucket). */
	datasets: ReadonlyArray<{ name: string; type: string; locked: boolean }>;
	now: number;
}

/** The dataset names a new bucket's checks need to know about. */
export function datasetsToCheck(input: S3Input): string[] {
	if (input.action !== 'bucket-create' || !input.dataset || bucketDatasetProblem(input.dataset)) return [];
	return [input.dataset, input.dataset.slice(0, input.dataset.lastIndexOf('/'))];
}

/** The uid or gid each entry of the form stands for, or why one can't be used. `current` are the grants already on the bucket, which may stay as they are. */
export function resolveGrants(grants: readonly S3GrantInput[], ctx: Pick<S3Context, 'accounts' | 'choices'>, current: readonly S3Grant[] = []): { grants: S3GrantParam[] } | { problem: string } {
	const bad = grantsProblem(grants);
	if (bad) return { problem: bad };
	const out: S3GrantParam[] = [];
	const seen = new Set<string>();
	for (const g of grants) {
		let xid: number | undefined;
		if (g.type !== 'EVERYONE') {
			if (g.xid !== null) {
				if (!current.some((c) => c.type === g.type && c.xid === g.xid)) return { problem: 'An entry names an id that is not on this bucket. Pick the user or group by name.' };
				xid = g.xid;
			} else if (g.type === 'USER') {
				const user = ctx.choices.users.includes(g.name) ? ctx.accounts.users.find((u) => u.username === g.name) : undefined;
				if (!user) return { problem: `${g.name} is not a user that can be given access.` };
				xid = user.uid;
			} else {
				const group = ctx.choices.groups.includes(g.name) ? ctx.accounts.groups.find((x) => x.name === g.name) : undefined;
				if (!group) return { problem: `${g.name} is not a group that can be given access.` };
				xid = group.gid;
			}
		}
		const key = `${g.type}:${xid ?? ''}`;
		if (seen.has(key)) return { problem: 'The same user or group is listed twice.' };
		seen.add(key);
		out.push({ principal_type: g.type, ...(xid !== undefined ? { xid } : {}), access: g.access });
	}
	return { grants: out };
}

const grantKey = (type: string, xid: number | null | undefined, access: string) => `${type}:${xid ?? ''}:${access}`;
export function sameGrants(a: readonly S3GrantParam[], b: readonly S3Grant[]): boolean {
	const left = a.map((g) => grantKey(g.principal_type, g.xid, g.access)).sort();
	const right = b.map((g) => grantKey(g.type, g.xid, g.access)).sort();
	return left.length === right.length && left.every((x, i) => x === right[i]);
}

const overlaps = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

/** Whether the account a key belongs to is one Remora would make a key for. */
function ownsUsableKey(key: S3Key, ctx: S3Context): boolean {
	const user = ctx.accounts.users.find((u) => u.username === key.username);
	return !!user && canHoldKey(user);
}

const NOT_USABLE = 'This key belongs to an account Remora does not handle keys for (root, a system account, an administrator or one that is gone). It can be switched off or deleted here; anything else is done in TrueNAS.';

/** What would be sent for a change of the settings: only what differs. */
export function settingsChange(input: Extract<S3Input, { action: 'settings' }>, s: S3Response): { listeners?: S3Listener[]; certificate?: number | null; region?: string } {
	const now = s.settings!;
	const same = (a: S3Listener[], b: S3Listener[]) => a.length === b.length && a.every((l, i) => l.address === b[i]!.address && l.port === b[i]!.port && l.tls === b[i]!.tls);
	return {
		...(same(input.listeners, now.listeners) ? {} : { listeners: input.listeners }),
		...(input.certificate === now.certificate ? {} : { certificate: input.certificate }),
		...(input.region === now.region ? {} : { region: input.region })
	};
}

/** Why a change can't be done right now; null when it can. */
export function s3Blocked(input: S3Input, s: S3Response, ctx: S3Context): string | null {
	if (s.problems.length) return `TrueNAS could not be read completely (${s.problems.join('; ')}), so nothing was changed.`;
	const bucket = (bid: number) => s.buckets.find((b) => b.id === bid);
	const key = (kid: number) => s.keys.find((k) => k.id === kid);
	const gone = (what: string) => `There is no such ${what} (it may have just been removed).`;

	const ownerBlocked = (owner: string) => (ctx.choices.users.includes(owner) ? null : `${owner} is not a user that can own a bucket.`);
	const expiryBlocked = (date: string) => {
		const at = expiryOf(date);
		if (at === null) return 'The expiry date is not a date.';
		return at <= ctx.now ? 'The expiry date has passed already.' : null;
	};

	switch (input.action) {
		case 'bucket-create': {
			const bad = bucketNameProblem(input.name) ?? (s.buckets.some((b) => b.name === input.name) ? `There is already a bucket called ${input.name}.` : null) ?? ownerBlocked(input.owner);
			if (bad) return bad;
			const grants = resolveGrants(input.grants, ctx);
			if ('problem' in grants) return grants.problem;
			if (!input.dataset) {
				if (input.layout === 'DATASET') return 'Name the dataset whose files the bucket is to serve.';
				return s.settings?.managedRoot ? null : 'Name a new dataset for the bucket (TrueNAS has no root dataset set for buckets).';
			}
			const pathBad = bucketDatasetProblem(input.dataset);
			if (pathBad) return pathBad;
			const used = s.buckets.find((b) => overlaps(b.dataset, input.dataset));
			if (used) return `${input.dataset} overlaps the dataset of bucket ${used.name} (${used.dataset}).`;
			const found = ctx.datasets.find((d) => d.name === input.dataset);
			if (input.layout === 'DATASET') {
				if (!found) return `There is no dataset ${input.dataset}.`;
				if (found.type !== 'FILESYSTEM') return `${input.dataset} is not a filesystem.`;
				return found.locked ? `${input.dataset} is locked.` : null;
			}
			if (found) return `${input.dataset} exists already. A bucket gets a new dataset (or use the read-only layout to serve an existing one).`;
			const parentName = input.dataset.slice(0, input.dataset.lastIndexOf('/'));
			const parent = ctx.datasets.find((d) => d.name === parentName);
			if (!parent) return `The parent dataset ${parentName} does not exist.`;
			if (parent.type !== 'FILESYSTEM') return `${parentName} is not a filesystem.`;
			return parent.locked ? `${parentName} is locked.` : null;
		}
		case 'bucket-update': {
			const b = bucket(input.id);
			if (!b) return gone('bucket');
			let changes = input.enabled !== undefined && input.enabled !== b.enabled;
			if (input.owner !== undefined && input.owner !== b.owner) {
				const bad = ownerBlocked(input.owner);
				if (bad) return bad;
				changes = true;
			}
			if (input.grants !== undefined) {
				const grants = resolveGrants(input.grants, ctx, b.grants);
				if ('problem' in grants) return grants.problem;
				if (!sameGrants(grants.grants, b.grants)) changes = true;
			}
			return changes ? null : 'Nothing to change.';
		}
		case 'bucket-delete': {
			const b = bucket(input.id);
			if (!b) return gone('bucket');
			return input.confirm === b.name ? null : `Type the bucket's name (${b.name}) to confirm.`;
		}
		case 'key-create': {
			const bad = accessKeyNameProblem(input.name) ?? (s.keys.some((k) => k.name === input.name) ? `There is already a key called ${input.name}.` : null);
			if (bad) return bad;
			if (!ctx.choices.keyUsers.includes(input.username)) return `Remora does not make keys for ${input.username}: only for ordinary accounts, never root, a system account or one with admin roles.`;
			return input.expires ? expiryBlocked(input.expires) : null;
		}
		case 'key-update': {
			const k = key(input.id);
			if (!k) return gone('access key');
			const renames = input.name !== undefined && input.name !== k.name;
			const switches = input.enabled !== undefined && input.enabled !== k.enabled;
			const expires = input.expires !== undefined;
			if (!renames && !switches && !expires) return 'Nothing to change.';
			if (renames) {
				const bad = accessKeyNameProblem(input.name!) ?? (s.keys.some((x) => x.id !== k.id && x.name === input.name) ? `There is already a key called ${input.name}.` : null);
				if (bad) return bad;
			}
			if ((switches && input.enabled) || expires) {
				if (!ownsUsableKey(k, ctx)) return NOT_USABLE;
				if (expires && input.expires) return expiryBlocked(input.expires);
			}
			return null;
		}
		case 'key-rotate': {
			const k = key(input.id);
			if (!k) return gone('access key');
			if (!ownsUsableKey(k, ctx)) return NOT_USABLE;
			if (k.manageBuckets) return 'This key may create and delete buckets, so its secret is rotated in TrueNAS.';
			return input.confirm === k.name ? null : `Type the key's name (${k.name}) to confirm.`;
		}
		case 'key-delete': {
			const k = key(input.id);
			if (!k) return gone('access key');
			return input.confirm === k.name ? null : `Type the key's name (${k.name}) to confirm.`;
		}
		case 'settings': {
			if (!s.settings) return 'The settings could not be read.';
			const bad =
				listenersProblem(input.listeners, ctx.choices.addresses) ??
				(input.certificate !== null && !ctx.choices.certificates.some((c) => c.id === input.certificate) ? 'That certificate is not one TrueNAS lists.' : null) ??
				regionProblem(input.region);
			if (bad) return bad;
			const change = settingsChange(input, s);
			if (!Object.keys(change).length) return 'Nothing to change.';
			if (s.service?.state === 'RUNNING' && (change.listeners || change.region !== undefined) && !input.acceptRestart) return 'This restarts the S3 service, which interrupts transfers in progress. Tick the box to accept that.';
			return null;
		}
	}
}

// --- the calls ------------------------------------------------------------------------------------------------------------------

/** Who has what, for the audit log: names, never a secret (there is none here). */
function grantText(grants: readonly S3GrantInput[]): string {
	if (!grants.length) return 'no grants';
	const t = grants.map((g) => `${g.type === 'EVERYONE' ? 'everyone' : `${g.type.toLowerCase()} ${g.name || g.xid}`} ${g.access.toLowerCase()}`).join(', ');
	return t.length > 300 ? `${t.slice(0, 300)}…` : t;
}

/**
 * Sends a change that `s3Blocked` allowed, each in exactly the shape built here. For a new or rotated access key the result holds the secret:
 * the caller hands it to the browser and keeps it nowhere.
 */
export function runS3(writer: Writer, actor: Actor, input: S3Input, s: S3Response, ctx: S3Context) {
	const bucket = (bid: number): S3Bucket => s.buckets.find((b) => b.id === bid)!;
	const key = (kid: number): S3Key => s.keys.find((k) => k.id === kid)!;
	/** TrueNAS takes a date in the same form it sends one, {"$date": ms}: an ISO string is refused ("Input should be a valid datetime", seen on file03 2026-12-15). */
	const expiresAt = (date: string) => ({ $date: expiryOf(date)! });
	switch (input.action) {
		case 'bucket-create': {
			const resolved = resolveGrants(input.grants, ctx) as { grants: S3GrantParam[] };
			const body = { name: input.name, layout: input.layout, owner: input.owner, grants: resolved.grants, enabled: input.enabled, ...(input.dataset ? { dataset: input.dataset } : {}) };
			const where = input.dataset || `under ${s.settings?.managedRoot}`;
			return writer.run(actor, 'sharing.s3.create', [body], `create S3 bucket ${input.name} (${input.layout === 'DATASET' ? 'read-only over' : 'dataset'} ${where}, owner ${input.owner}, ${grantText(input.grants)})`);
		}
		case 'bucket-update': {
			const b = bucket(input.id);
			const body: { owner?: string; grants?: S3GrantParam[]; enabled?: boolean } = {};
			const said: string[] = [];
			if (input.owner !== undefined && input.owner !== b.owner) {
				body.owner = input.owner;
				said.push(`owner ${input.owner}`);
			}
			if (input.grants !== undefined) {
				const resolved = resolveGrants(input.grants, ctx, b.grants) as { grants: S3GrantParam[] };
				if (!sameGrants(resolved.grants, b.grants)) {
					body.grants = resolved.grants;
					said.push(grantText(input.grants));
				}
			}
			if (input.enabled !== undefined && input.enabled !== b.enabled) {
				body.enabled = input.enabled;
				said.push(input.enabled ? 'switched on' : 'switched off');
			}
			return writer.run(actor, 'sharing.s3.update', [input.id, body], `change S3 bucket ${b.name} (${said.join('; ')})`);
		}
		case 'bucket-delete': {
			const b = bucket(input.id);
			return writer.run(actor, 'sharing.s3.delete', [input.id], `remove S3 bucket ${b.name} (dataset ${b.dataset} and its objects are kept)`);
		}
		case 'key-create': {
			const body = { name: input.name, username: input.username, enabled: true, ...(input.expires ? { expires_at: expiresAt(input.expires) } : {}) };
			return writer.run(actor, 's3.accesskey.create', [body], `create S3 access key ${input.name} for ${input.username}${input.expires ? ` (expires ${input.expires})` : ''}`);
		}
		case 'key-update': {
			const k = key(input.id);
			const body: { name?: string; enabled?: boolean; expires_at?: { $date: number } | null } = {};
			const said: string[] = [];
			if (input.name !== undefined && input.name !== k.name) {
				body.name = input.name;
				said.push(`renamed to ${input.name}`);
			}
			if (input.enabled !== undefined && input.enabled !== k.enabled) {
				body.enabled = input.enabled;
				said.push(input.enabled ? 'switched on' : 'switched off');
			}
			if (input.expires !== undefined) {
				body.expires_at = input.expires ? expiresAt(input.expires) : null;
				said.push(input.expires ? `expires ${input.expires}` : 'no expiry');
			}
			return writer.run(actor, 's3.accesskey.update', [input.id, body], `change S3 access key ${k.name} (${said.join(', ')})`);
		}
		case 'key-rotate': {
			const k = key(input.id);
			return writer.run(actor, 's3.accesskey.update', [input.id, { rotate: true }], `rotate the secret of S3 access key ${k.name} (${k.username})`);
		}
		case 'key-delete': {
			const k = key(input.id);
			return writer.run(actor, 's3.accesskey.delete', [input.id], `delete S3 access key ${k.name} (${k.username ?? 'account gone'})`);
		}
		case 'settings': {
			const change = settingsChange(input, s);
			const said = [
				change.listeners ? `listens on ${change.listeners.length ? change.listeners.map((l) => `${l.address}:${l.port}${l.tls ? ' TLS' : ''}`).join(', ') : 'the default (all addresses, port 9000, no TLS)'}` : '',
				change.certificate !== undefined ? `certificate ${change.certificate === null ? 'of the web interface' : (ctx.choices.certificates.find((c) => c.id === change.certificate)?.name ?? change.certificate)}` : '',
				change.region !== undefined ? `region ${change.region || 'any'}` : ''
			].filter(Boolean);
			return writer.run(actor, 's3.update', [change], `change S3 service settings (${said.join('; ')})`);
		}
	}
}
