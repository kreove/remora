import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { createDataset, deleteDataset, parseCreateDatasetInput, parseDeleteDatasetInput, parseUpdateDatasetInput, updateDataset } from './dataset-writes.ts';
import { InputError } from './shares.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

describe('dataset input', () => {
	it('takes only the settings the editor offers, for one named dataset', () => {
		expect(parseUpdateDatasetInput({ name: 'minivault/nvr_frigate', quota: 805306368000, compression: 'ZSTD', comments: ' cameras ' })).toEqual({
			name: 'minivault/nvr_frigate',
			changes: { quota: 805306368000, compression: 'ZSTD', comments: 'cameras' }
		});
		expect(parseUpdateDatasetInput({ name: 'vault/x', quota: null, refquota: 0 }).changes).toEqual({ quota: null, refquota: null });
		for (const extra of ['deduplication', 'checksum', 'special_small_block_size', 'acltype', 'encryption', 'user_properties', 'volsize']) {
			expect(() => parseUpdateDatasetInput({ name: 'vault/x', quota: null, [extra]: 'x' })).toThrow(new RegExp(`Not accepted here: ${extra}`));
		}
		expect(() => parseUpdateDatasetInput({ name: 'vault/x' })).toThrow(/Nothing to change/);
	});

	it('takes record size, sync, copies and exec, and wants a tick before sync goes off', () => {
		expect(parseUpdateDatasetInput({ name: 'vault/x', recordsize: '1M', sync: 'ALWAYS', copies: '2', exec: 'OFF' }).changes).toEqual({ recordsize: '1M', sync: 'ALWAYS', copies: '2', exec: 'OFF' });
		expect(parseUpdateDatasetInput({ name: 'vault/x', recordsize: 'INHERIT', copies: 'INHERIT' }).changes).toEqual({ recordsize: 'INHERIT', copies: 'INHERIT' });
		for (const bad of [{ recordsize: '3K' }, { recordsize: 131072 }, { sync: 'off' }, { copies: '4' }, { copies: 2 }, { exec: 'yes' }]) {
			expect(() => parseUpdateDatasetInput({ name: 'vault/x', ...bad })).toThrow(/must be one of/);
		}
		expect(() => parseUpdateDatasetInput({ name: 'vault/x', sync: 'DISABLED' })).toThrow(/Tick the box/);
		expect(() => parseUpdateDatasetInput({ name: 'vault/x', sync: 'DISABLED', acceptSyncOff: 'yes' })).toThrow(/Tick the box/);
		expect(parseUpdateDatasetInput({ name: 'vault/x', sync: 'DISABLED', acceptSyncOff: true }).changes).toEqual({ sync: 'DISABLED' });
		// the tick alone is not a change, and does not apply to other values
		expect(() => parseUpdateDatasetInput({ name: 'vault/x', acceptSyncOff: true })).toThrow(/Nothing to change/);
		expect(parseUpdateDatasetInput({ name: 'vault/x', sync: 'STANDARD' }).changes).toEqual({ sync: 'STANDARD' });
	});

	it('takes quota alert levels as whole percentages or INHERIT, warning below critical', () => {
		expect(parseUpdateDatasetInput({ name: 'vault/x', quota_warning: 70, quota_critical: 90, refquota_warning: 'INHERIT' }).changes).toEqual({
			quota_warning: 70,
			quota_critical: 90,
			refquota_warning: 'INHERIT'
		});
		for (const bad of [101, -1, 70.5, '70', null, 'inherit']) {
			expect(() => parseUpdateDatasetInput({ name: 'vault/x', quota_warning: bad })).toThrow(/whole number from 0 to 100/);
		}
		expect(() => parseUpdateDatasetInput({ name: 'vault/x', quota_warning: 90, quota_critical: 80 })).toThrow(/lower than the critical/);
		expect(() => parseUpdateDatasetInput({ name: 'vault/x', refquota_warning: 90, refquota_critical: 90 })).toThrow(/lower than the critical/);
		// an inherited level is not compared here: TrueNAS knows the parent's
		expect(parseUpdateDatasetInput({ name: 'vault/x', quota_warning: 90, quota_critical: 'INHERIT' }).changes).toEqual({ quota_warning: 90, quota_critical: 'INHERIT' });
		expect(parseCreateDatasetInput({ parent: 'vault', name: 'x', quota: 1073741824, quota_warning: 60 }).changes).toEqual({ quota: 1073741824, quota_warning: 60 });
		expect(() => parseCreateDatasetInput({ parent: 'vault', name: 'x', refquota_warning: 60 })).toThrow(/Not accepted here: refquota_warning/);
	});

	it('refuses bad values, bad names and system datasets', () => {
		expect(() => parseUpdateDatasetInput({ name: 'vault/x', compression: 'LZ5' })).toThrow(/compression must be one of/);
		expect(() => parseUpdateDatasetInput({ name: 'vault/x', snapdir: 'yes' })).toThrow(InputError);
		expect(() => parseUpdateDatasetInput({ name: 'vault/x', quota: '750G' })).toThrow(/size in bytes/);
		expect(() => parseUpdateDatasetInput({ name: 'vault/x', quota: -1 })).toThrow(/size in bytes/);
		expect(() => parseUpdateDatasetInput({ name: 'vault/x', quota: 1.5 })).toThrow(/size in bytes/);
		expect(() => parseUpdateDatasetInput({ name: 'vault/x', refquota: 536870912 })).toThrow(/at least 1 GiB/);
		expect(parseUpdateDatasetInput({ name: 'vault/x', reservation: 536870912 }).changes).toEqual({ reservation: 536870912 });
		expect(() => parseUpdateDatasetInput({ name: 'vault/x', comments: 5 })).toThrow(/Comment must be text/);
		expect(() => parseUpdateDatasetInput({ name: 'vault/x', comments: 'a\nb' })).toThrow(/control characters/);
		expect(() => parseUpdateDatasetInput({ name: 'vault/@snap', quota: null })).toThrow(/not a dataset name/);
		expect(() => parseUpdateDatasetInput({ name: 'vault/.system', quota: null })).toThrow(/system datasets/);
		expect(() => parseUpdateDatasetInput({ quota: null })).toThrow(/not a dataset name/);
	});

	it('takes the same settings at creation, leaves out what is inherited, and wants the tick for sync off', () => {
		expect(parseCreateDatasetInput({ parent: 'vault', name: 'x', recordsize: '1M', sync: 'ALWAYS', copies: '2', exec: 'OFF', atime: 'OFF', compression: 'INHERIT' }).changes).toEqual({ recordsize: '1M', sync: 'ALWAYS', copies: '2', exec: 'OFF', atime: 'OFF' });
		expect(() => parseCreateDatasetInput({ parent: 'vault', name: 'x', sync: 'DISABLED' })).toThrow(/Tick the box/);
		expect(parseCreateDatasetInput({ parent: 'vault', name: 'x', sync: 'DISABLED', acceptSyncOff: true }).changes).toEqual({ sync: 'DISABLED' });
		expect(() => parseCreateDatasetInput({ parent: 'vault', name: 'x', recordsize: '3K' })).toThrow(/must be one of/);
		for (const extra of ['readonly', 'snapdir', 'deduplication']) expect(() => parseCreateDatasetInput({ parent: 'vault', name: 'x', [extra]: 'ON' })).toThrow(new RegExp(`Not accepted here: ${extra}`));
	});

	it('encrypts a new dataset only with a typed passphrase, a tick, and nothing like a key', () => {
		const base = { parent: 'vault', name: 'x', encrypt: true, passphrase: 'correct horse', acceptNoRecovery: true };
		expect(parseCreateDatasetInput(base).passphrase).toBe('correct horse');
		expect(parseCreateDatasetInput({ parent: 'vault', name: 'x' }).passphrase).toBeNull();
		expect(() => parseCreateDatasetInput({ ...base, acceptNoRecovery: undefined })).toThrow(/Tick the box/);
		expect(() => parseCreateDatasetInput({ ...base, passphrase: 'short' })).toThrow(/at least 8/);
		expect(() => parseCreateDatasetInput({ ...base, passphrase: 'two\nlines here' })).toThrow(/control characters/);
		expect(() => parseCreateDatasetInput({ ...base, passphrase: 12345678 })).toThrow(/Type a passphrase/);
		expect(() => parseCreateDatasetInput({ parent: 'vault', name: 'x', passphrase: 'correct horse' })).toThrow(/only goes with encrypt/);
		expect(() => parseCreateDatasetInput({ ...base, encrypt: 'yes' })).toThrow(/true or false/);
		for (const extra of ['key', 'generate_key', 'encryption_options', 'algorithm', 'pbkdf2iters']) expect(() => parseCreateDatasetInput({ ...base, [extra]: 'x' })).toThrow(new RegExp(`Not accepted here: ${extra}`));
	});

	it('creates one filesystem under a parent, with a few settings', () => {
		expect(parseCreateDatasetInput({ parent: 'minivault/remora-scratch', name: 'kid', comments: 'test', quota: 1073741824, compression: 'LZ4' })).toEqual({
			parent: 'minivault/remora-scratch',
			name: 'kid',
			shareType: 'GENERIC',
			passphrase: null,
			changes: { comments: 'test', quota: 1073741824, compression: 'LZ4' }
		});
		expect(parseCreateDatasetInput({ parent: 'vault', name: 'x', shareType: 'SMB' }).shareType).toBe('SMB');
		expect(() => parseCreateDatasetInput({ parent: 'vault', name: 'a/b' })).toThrow(/letters, digits/);
		expect(() => parseCreateDatasetInput({ parent: 'vault', name: '.hidden' })).toThrow(/letters, digits/);
		expect(() => parseCreateDatasetInput({ parent: 'vault', name: 'x', shareType: 'APPS' })).toThrow(/Type must be/);
		expect(() => parseCreateDatasetInput({ parent: 'vault/.system', name: 'x' })).toThrow(/system datasets/);
		expect(() => parseCreateDatasetInput({ parent: 'vault', name: 'x', encryption: true })).toThrow(/Not accepted here: encryption/);
		expect(() => parseCreateDatasetInput({ parent: 'vault', name: 'x', reservation: 1 })).toThrow(/Not accepted here: reservation/);
	});

	it('deletes one named dataset, only when its name is typed back, never a pool', () => {
		expect(parseDeleteDatasetInput({ name: 'vault/x', confirm: 'vault/x' })).toEqual({ name: 'vault/x' });
		expect(() => parseDeleteDatasetInput({ name: 'vault/x' })).toThrow(/Type the dataset name/);
		expect(() => parseDeleteDatasetInput({ name: 'vault/x', confirm: 'vault/y' })).toThrow(/Type the dataset name/);
		expect(() => parseDeleteDatasetInput({ name: 'vault', confirm: 'vault' })).toThrow(/never deletes a pool/);
		expect(() => parseDeleteDatasetInput({ name: 'vault/ix-apps', confirm: 'vault/ix-apps' })).toThrow(/system datasets/);
		expect(() => parseDeleteDatasetInput({ name: 'vault/x', confirm: 'vault/x', recursive: true })).toThrow(/Not accepted here: recursive/);
	});

	it('allows create, update and delete on the write connection, and nothing else about datasets', () => {
		for (const m of ['pool.dataset.create', 'pool.dataset.update', 'pool.dataset.delete']) {
			expect(isWriteMethod(m)).toBe(true);
			expect(isReadMethod(m)).toBe(false);
		}
		for (const m of ['pool.dataset.change_key', 'pool.dataset.destroy_snapshots', 'pool.dataset.export_key']) {
			expect(isWriteMethod(m)).toBe(false);
			expect(isReadMethod(m)).toBe(false);
		}
		expect(isReadMethod('pool.dataset.attachments')).toBe(true);
		expect(isReadMethod('pool.dataset.snapshot_count')).toBe(true);
	});
});

describe('dataset writes against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('pool.dataset.update', () => ({}));
		server.handlers.set('pool.dataset.create', () => ({}));
		server.handlers.set('pool.dataset.delete', () => true);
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

	it('updates with only the changed settings, and audits their names but not their values', async () => {
		await updateDataset(writer, actor, 'minivault/remora-scratch', { quota: null, reservation: null, comments: 'secret-looking text' });
		expect(server.calls.at(-1)).toEqual({ method: 'pool.dataset.update', params: ['minivault/remora-scratch', { quota: null, reservation: 0, comments: 'secret-looking text' }] });
		const last = audit.at(-1)!;
		expect(last).toContain('dataset minivault/remora-scratch (quota, reservation, comments)');
		expect(last).not.toContain('secret-looking');
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok']);
	});

	it('sends copies as a number and the other new settings as they are', async () => {
		await updateDataset(writer, actor, 'minivault/remora-scratch', { recordsize: '1M', sync: 'ALWAYS', copies: '2', exec: 'OFF' });
		expect(server.calls.at(-1)).toEqual({ method: 'pool.dataset.update', params: ['minivault/remora-scratch', { recordsize: '1M', sync: 'ALWAYS', copies: 2, exec: 'OFF' }] });
		await updateDataset(writer, actor, 'minivault/remora-scratch', { copies: 'INHERIT' });
		expect(server.calls.at(-1)).toEqual({ method: 'pool.dataset.update', params: ['minivault/remora-scratch', { copies: 'INHERIT' }] });
		expect(audit.at(-1)!).toContain('(copies)');
	});

	it('creates an encrypted dataset with the passphrase once, and keeps it out of the audit log and the errors', async () => {
		await createDataset(writer, actor, { parent: 'minivault/remora-scratch', name: 'safe', shareType: 'GENERIC', passphrase: 'correct horse', changes: {} });
		expect(server.calls.at(-1)).toEqual({
			method: 'pool.dataset.create',
			params: [{ name: 'minivault/remora-scratch/safe', type: 'FILESYSTEM', share_type: 'GENERIC', create_ancestors: false, encryption: true, inherit_encryption: false, encryption_options: { generate_key: false, passphrase: 'correct horse' } }]
		});
		expect(audit.join('\n')).not.toContain('correct horse');
		expect(audit.at(-1)!).toContain('encrypted with a passphrase');
		server.handlers.set('pool.dataset.create', () => {
			throw new Error('bad value correct horse');
		});
		const err = await createDataset(writer, actor, { parent: 'minivault/remora-scratch', name: 'safe2', shareType: 'GENERIC', passphrase: 'correct horse', changes: {} }).catch((e: Error) => e);
		expect(String((err as Error).message)).not.toContain('correct horse');
		expect(audit.join('\n')).not.toContain('correct horse');
	});

	it('creates a filesystem without ancestors, encryption options or anything unnamed', async () => {
		await createDataset(writer, actor, { parent: 'minivault/remora-scratch', name: 'kid', shareType: 'SMB', passphrase: null, changes: { compression: 'LZ4', quota: 2147483648 } });
		expect(server.calls.at(-1)).toEqual({
			method: 'pool.dataset.create',
			params: [{ name: 'minivault/remora-scratch/kid', type: 'FILESYSTEM', share_type: 'SMB', create_ancestors: false, compression: 'LZ4', quota: 2147483648 }]
		});
	});

	it('deletes one dataset, not recursively and not forced', async () => {
		await deleteDataset(writer, actor, 'minivault/remora-scratch/kid');
		expect(server.calls.at(-1)).toEqual({ method: 'pool.dataset.delete', params: ['minivault/remora-scratch/kid', { recursive: false, force: false }] });
		expect(audit.at(-1)).toContain('"target":"dataset minivault/remora-scratch/kid","outcome":"ok"');
	});
});
