import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { S3_KEY_FIELDS } from '../api/fields.ts';
import { bucketDatasetProblem, bucketNameProblem, listenersProblem } from '../s3.ts';
import type { AccountsResponse } from '../accounts.ts';
import { toAccounts } from './accounts.ts';
import { setAuditSink } from './audit.ts';
import { s3KeysQuery } from './queries.ts';
import { toS3, toS3Choices, type S3Raw } from './s3.ts';
import { parseS3Input, runS3, s3Blocked, type S3Context, type S3Input } from './s3-writes.ts';
import { InputError } from './shares.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const NOW = Date.parse('2026-12-15T12:00:00Z');

const accounts: AccountsResponse = toAccounts(
	[
		{ id: 1, uid: 0, username: 'root', builtin: true, roles: ['FULL_ADMIN'], groups: [] },
		{ id: 2, uid: 950, username: 'truenas_admin', builtin: false, roles: ['FULL_ADMIN'], groups: [] },
		{ id: 3, uid: 568, username: 'apps', builtin: true, roles: [], groups: [] },
		{ id: 4, uid: 3000, username: 'alice', builtin: false, roles: [], groups: [] },
		{ id: 5, uid: 3001, username: 'bob', builtin: false, roles: [], groups: [], sudo_commands: ['ALL'] },
		{ id: 6, uid: 90001, username: 'AD\\carol', local: false, immutable: true, builtin: false, roles: [], groups: [] },
		{ id: 7, uid: 3002, username: 'svc', immutable: true, builtin: false, roles: [], groups: [] }
	],
	[
		{ id: 10, gid: 545, name: 'builtin_users', builtin: true, users: [] },
		{ id: 11, gid: 3100, name: 'backup', builtin: false, users: [] }
	],
	NOW
);

const choices = toS3Choices({ '0.0.0.0': '0.0.0.0', '10.0.0.5': '10.0.0.5' }, [{ id: 1, name: 'truenas_default', cert_type: 'CERTIFICATE' }, { id: 2, name: 'my-ca', cert_type: 'CA' }], accounts);

function raw(o: Partial<S3Raw> = {}): S3Raw {
	return {
		service: [{ service: 's3', state: 'RUNNING', enable: true }],
		config: { id: 1, listeners: [], certificate: null, region: '', managed_root_dataset: '', global_grants: [] },
		buckets: [
			{ id: 1, name: 'backups', dataset: 'tank/s3/backups', layout: 'BUCKET', enabled: true, locked: false, owner: 'alice', grants: [{ principal_type: 'GROUP', xid: 545, name: 'builtin_users', access: 'READONLY' }], versioning: 'OFF', object_lock: false }
		],
		keys: [
			{ id: 3, name: 'alice-laptop', username: 'alice', access_key: 'AKIAEXAMPLE000001', enabled: true, status: 'ENABLED', expires_at: null, manage_buckets: false },
			{ id: 4, name: 'admin-key', username: 'truenas_admin', access_key: 'AKIAEXAMPLE000002', enabled: false, status: 'DISABLED', expires_at: null, manage_buckets: false }
		],
		problems: [],
		now: NOW,
		...o
	};
}

const state = (o: Partial<S3Raw> = {}) => toS3(raw(o));
const ctx = (o: Partial<S3Context> = {}): S3Context => ({ accounts, choices, datasets: [{ name: 'tank/s3', type: 'FILESYSTEM', locked: false }, { name: 'tank/media', type: 'FILESYSTEM', locked: false }], now: NOW, ...o });
const blocked = (input: unknown, s = state(), c = ctx()) => s3Blocked(parseS3Input(input), s, c);

describe('the S3 picture', () => {
	it('never lets a secret through, even if one were sent', () => {
		const dirty = raw({ keys: [{ id: 1, name: 'k', username: 'alice', access_key: 'AKIA', enabled: true, status: 'ENABLED', secret: 'TOPSECRETVALUE', user_identifier: 3000 }] });
		expect(JSON.stringify(toS3(dirty))).not.toMatch(/TOPSECRET/);
	});

	it('never asks for a secret', () => {
		expect([...S3_KEY_FIELDS]).not.toContain('secret');
		expect(JSON.stringify(s3KeysQuery())).not.toMatch(/secret/);
	});

	it('notes plain HTTP, a stopped service with buckets and broken keys', () => {
		const s = state({ service: [{ service: 's3', state: 'STOPPED', enable: false }], keys: [{ id: 1, name: 'old', username: 'alice', status: 'SECRET_LOST', enabled: true }] });
		const text = s.notes.map((n) => n.text).join('\n');
		expect(text).toMatch(/stopped, so the bucket is not being served/);
		expect(text).toMatch(/plain HTTP/);
		expect(text).toMatch(/old lost its secret/);
	});

	it('offers ordinary accounts only for keys', () => {
		expect(choices.keyUsers).toEqual(['AD\\carol', 'alice']);
		expect(choices.users).not.toContain('root');
		expect(choices.users).not.toContain('apps');
		expect(choices.groups).toEqual(['backup']);
		expect(choices.certificates).toEqual([{ id: 1, name: 'truenas_default' }]);
	});
});

describe('the names and addresses', () => {
	it('checks bucket names and datasets', () => {
		expect(bucketNameProblem('my-bucket.1')).toBeNull();
		for (const bad of ['ab', 'Upper', '-a-', 'a..b', '10.0.0.1']) expect(bucketNameProblem(bad)).not.toBeNull();
		expect(bucketDatasetProblem('tank/s3/x')).toBeNull();
		for (const bad of ['tank', '/mnt/tank/x', 'tank/.system/x', 'tank/ix-apps/x', 'tank/../x', 'tank//x']) expect(bucketDatasetProblem(bad)).not.toBeNull();
	});

	it("refuses unknown addresses, doubles and the web interface's ports", () => {
		const a = ['0.0.0.0'];
		expect(listenersProblem([{ address: '0.0.0.0', port: 9000, tls: false }], a)).toBeNull();
		expect(listenersProblem([{ address: '1.2.3.4', port: 9000, tls: false }], a)).toMatch(/not an address/);
		expect(listenersProblem([{ address: '0.0.0.0', port: 443, tls: true }], a)).toMatch(/web interface/);
		expect(listenersProblem([{ address: '0.0.0.0', port: 9000, tls: false }, { address: '0.0.0.0', port: 9000, tls: true }], a)).toMatch(/twice/);
	});
});

describe('parseS3Input', () => {
	it('refuses unknown actions and any key the action does not know', () => {
		expect(() => parseS3Input({ action: 'recover' })).toThrow(/Unknown S3 action/);
		expect(() => parseS3Input({ action: 'toString' })).toThrow(InputError);
		expect(() => parseS3Input(null)).toThrow(InputError);
		const bucket = { action: 'bucket-create', name: 'abc', layout: 'BUCKET', owner: 'alice' };
		expect(() => parseS3Input({ ...bucket, versioning: 'ENABLED' })).toThrow(/Not accepted here: versioning/);
		expect(() => parseS3Input({ ...bucket, object_lock: true })).toThrow(/object_lock/);
		expect(() => parseS3Input({ ...bucket, grants: [{ type: 'USER', name: 'alice', access: 'READONLY', uid: 0 }] })).toThrow(/Not accepted here: uid/);
		expect(() => parseS3Input({ action: 'key-create', name: 'k', username: 'alice', secret: 'x'.repeat(20) })).toThrow(/Not accepted here: secret/);
		expect(() => parseS3Input({ action: 'key-create', name: 'k', username: 'alice', manage_buckets: true })).toThrow(/manage_buckets/);
		expect(() => parseS3Input({ action: 'bucket-delete', id: 1, confirm: 'x', force: true })).toThrow(/force/);
		expect(() => parseS3Input({ action: 'settings', listeners: [], managed_root_dataset: 'tank' })).toThrow(/managed_root_dataset/);
	});
});

describe('what is refused', () => {
	const create = { action: 'bucket-create', name: 'photos', layout: 'BUCKET', dataset: 'tank/s3/photos', owner: 'alice', grants: [], enabled: true };

	it('stops everything when TrueNAS could not be read completely', () => {
		expect(blocked(create, state({ problems: ['Buckets: no'] }))).toMatch(/could not be read/);
	});

	it('makes a bucket only on a new dataset under an existing one, with an owner and grants that can be resolved', () => {
		expect(blocked(create)).toBeNull();
		expect(blocked({ ...create, name: 'backups' })).toMatch(/already a bucket/);
		expect(blocked({ ...create, owner: 'root' })).toMatch(/can own/);
		expect(blocked({ ...create, dataset: '' })).toMatch(/no root dataset/);
		expect(blocked({ ...create, dataset: 'tank/s3/backups/inner' })).toMatch(/overlaps/);
		expect(blocked({ ...create, dataset: 'tank/s3' })).toMatch(/overlaps/);
		expect(blocked({ ...create, dataset: 'tank/media' })).toMatch(/exists already/);
		expect(blocked({ ...create, dataset: 'tank/nope/x' })).toMatch(/does not exist/);
		expect(blocked({ ...create, grants: [{ type: 'USER', name: 'root', access: 'READWRITE' }] })).toMatch(/not a user/);
		expect(blocked({ ...create, grants: [{ type: 'GROUP', name: 'builtin_users', access: 'READWRITE' }] })).toMatch(/not a group/);
		expect(blocked({ ...create, grants: [{ type: 'GROUP', name: '', xid: 0, access: 'READWRITE' }] })).toMatch(/not on this bucket/);
	});

	it('serves an existing filesystem read-only', () => {
		const ro = { ...create, layout: 'DATASET', dataset: 'tank/media' };
		expect(blocked(ro)).toBeNull();
		expect(blocked({ ...ro, dataset: '' })).toMatch(/Name the dataset/);
		expect(blocked({ ...ro, dataset: 'tank/none' })).toMatch(/no dataset/);
		expect(blocked(ro, state(), ctx({ datasets: [{ name: 'tank/media', type: 'VOLUME', locked: false }] }))).toMatch(/not a filesystem/);
		expect(blocked(ro, state(), ctx({ datasets: [{ name: 'tank/media', type: 'FILESYSTEM', locked: true }] }))).toMatch(/locked/);
	});

	it('keeps a grant that is already there, and sees when nothing changes', () => {
		const same = [{ type: 'GROUP', name: 'builtin_users', xid: 545, access: 'READONLY' }];
		expect(blocked({ action: 'bucket-update', id: 1, grants: same })).toMatch(/Nothing to change/);
		expect(blocked({ action: 'bucket-update', id: 1, grants: [...same, { type: 'USER', name: 'AD\\carol', access: 'READWRITE' }] })).toBeNull();
		expect(blocked({ action: 'bucket-update', id: 9, enabled: false })).toMatch(/no such bucket/);
	});

	it('wants the name typed to remove or rotate', () => {
		expect(blocked({ action: 'bucket-delete', id: 1, confirm: 'backup' })).toMatch(/Type the bucket/);
		expect(blocked({ action: 'key-delete', id: 3, confirm: '' })).toMatch(/Type the key/);
		expect(blocked({ action: 'key-rotate', id: 3, confirm: 'alice-laptop' })).toBeNull();
	});

	it('makes and renews keys only for ordinary accounts', () => {
		const key = { action: 'key-create', name: 'new', username: 'alice' };
		expect(blocked(key)).toBeNull();
		for (const username of ['root', 'truenas_admin', 'apps', 'bob', 'svc', 'nobody']) expect(blocked({ ...key, username })).toMatch(/does not make keys/);
		expect(blocked({ ...key, expires: '2026-12-01' })).toMatch(/passed/);
		expect(blocked({ ...key, expires: '2027-02-30' })).toMatch(/not a date/);
		// an administrator's key made in TrueNAS: it may be renamed or deleted here, never switched on, extended or renewed
		expect(blocked({ action: 'key-update', id: 4, enabled: true })).toMatch(/does not handle keys/);
		expect(blocked({ action: 'key-update', id: 4, expires: '' })).toMatch(/does not handle keys/);
		expect(blocked({ action: 'key-rotate', id: 4, confirm: 'admin-key' })).toMatch(/does not handle keys/);
		expect(blocked({ action: 'key-delete', id: 4, confirm: 'admin-key' })).toBeNull();
		expect(blocked({ action: 'key-update', id: 3, enabled: false })).toBeNull();
	});

	it('does not renew a key that manages buckets', () => {
		const s = state({ keys: [{ id: 3, name: 'alice-laptop', username: 'alice', status: 'ENABLED', enabled: true, manage_buckets: true }] });
		expect(blocked({ action: 'key-rotate', id: 3, confirm: 'alice-laptop' }, s)).toMatch(/in TrueNAS/);
	});

	it('asks for a tick before restarting a running service', () => {
		const settings = { action: 'settings', listeners: [{ address: '10.0.0.5', port: 9000, tls: true }], certificate: null, region: '' };
		expect(blocked(settings)).toMatch(/restarts/);
		expect(blocked({ ...settings, acceptRestart: true })).toBeNull();
		expect(blocked({ ...settings, listeners: [] })).toMatch(/Nothing to change/);
		expect(blocked({ ...settings, listeners: [], certificate: 1 })).toBeNull();
		expect(blocked({ ...settings, listeners: [], certificate: 2 })).toMatch(/not one TrueNAS lists/);
	});
});

describe('the calls against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('sharing.s3.create', () => ({ id: 2 }));
		server.handlers.set('sharing.s3.update', () => ({ id: 1 }));
		server.handlers.set('sharing.s3.delete', () => true);
		server.handlers.set('s3.accesskey.create', () => ({ id: 9, access_key: 'AKIANEW', secret: 'THE-NEW-SECRET-VALUE' }));
		server.handlers.set('s3.accesskey.update', () => ({ id: 3, access_key: 'AKIAEXAMPLE000001', secret: 'THE-ROTATED-SECRET' }));
		server.handlers.set('s3.accesskey.delete', () => true);
		server.handlers.set('s3.update', () => ({}));
		conn = new TrueNASConnection({ url: server.url, apiKey: 'write-key', allowInsecureTransport: true, isMethodAllowed: isWriteMethod, allowlistName: 'write', logger: quiet });
		conn.start();
		await conn.waitUntilReady(2000);
		writer = new Writer({ client: conn, authConfigured: true });
		audit = [];
		setAuditSink((l) => audit.push(l));
	});

	afterEach(async () => {
		await conn.stop();
		await server.close();
		setAuditSink((l) => console.log(l));
	});

	const send = (input: unknown, s = state()) => runS3(writer, actor, parseS3Input(input) as S3Input, s, ctx());
	const last = () => server.calls.at(-1);

	it('creates a bucket with ids for the grants and nothing else', async () => {
		await send({ action: 'bucket-create', name: 'photos', layout: 'BUCKET', dataset: 'tank/s3/photos', owner: 'alice', grants: [{ type: 'GROUP', name: 'backup', access: 'READWRITE' }, { type: 'EVERYONE', access: 'READONLY' }], enabled: true });
		expect(last()).toEqual({ method: 'sharing.s3.create', params: [{ name: 'photos', layout: 'BUCKET', owner: 'alice', grants: [{ principal_type: 'GROUP', xid: 3100, access: 'READWRITE' }, { principal_type: 'EVERYONE', access: 'READONLY' }], enabled: true, dataset: 'tank/s3/photos' }] });
		expect(audit.join('\n')).toMatch(/group backup readwrite/);
	});

	it('sends only what changes, and only the id to remove', async () => {
		await send({ action: 'bucket-update', id: 1, owner: 'alice', enabled: false });
		expect(last()).toEqual({ method: 'sharing.s3.update', params: [1, { enabled: false }] });
		await send({ action: 'bucket-delete', id: 1, confirm: 'backups' });
		expect(last()).toEqual({ method: 'sharing.s3.delete', params: [1] });
		await send({ action: 'key-delete', id: 3, confirm: 'alice-laptop' });
		expect(last()).toEqual({ method: 's3.accesskey.delete', params: [3] });
	});

	it('creates and rotates keys without the secret ever reaching the audit log', async () => {
		const made = await send({ action: 'key-create', name: 'new', username: 'alice', expires: '2027-01-31' });
		expect(last()).toEqual({ method: 's3.accesskey.create', params: [{ name: 'new', username: 'alice', enabled: true, expires_at: { $date: Date.parse('2027-01-31T23:59:59Z') } }] });
		expect(made.result).toMatchObject({ secret: 'THE-NEW-SECRET-VALUE' });
		await send({ action: 'key-rotate', id: 3, confirm: 'alice-laptop' });
		expect(last()).toEqual({ method: 's3.accesskey.update', params: [3, { rotate: true }] });
		expect(audit.length).toBeGreaterThan(3);
		expect(audit.join('\n')).not.toMatch(/SECRET-VALUE|ROTATED-SECRET/);
	});

	it('sends only the settings that differ', async () => {
		await send({ action: 'settings', listeners: [], certificate: 1, region: '' });
		expect(last()).toEqual({ method: 's3.update', params: [{ certificate: 1 }] });
	});

	it('keeps the writes off the read list and the destructive methods off both', () => {
		for (const m of ['sharing.s3.create', 's3.accesskey.create', 's3.update']) expect(isReadMethod(m)).toBe(false);
		for (const m of ['sharing.s3.recover', 'sharing.s3.force_disable_versioning']) expect(isWriteMethod(m) || isReadMethod(m)).toBe(false);
	});
});
