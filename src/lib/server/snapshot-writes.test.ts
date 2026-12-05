import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { InputError } from './shares.ts';
import { createSnapshot, deleteSnapshot, MAX_DELETE, parseCreateSnapshotInput, parseDeleteSnapshotsInput, parseRollbackInput, rollbackBlocked, rollbackSnapshot } from './snapshot-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

describe('snapshot input', () => {
	it('takes a dataset, an explicit name and the recursive choice, nothing else', () => {
		expect(parseCreateSnapshotInput({ dataset: 'minivault/remora-scratch', name: 'manual-2026-12-04_15-00', recursive: false })).toEqual({
			dataset: 'minivault/remora-scratch',
			name: 'manual-2026-12-04_15-00',
			recursive: false
		});
		expect(() => parseCreateSnapshotInput({ dataset: 'vault', name: 'x', recursive: false, properties: { a: 1 } })).toThrow(/Not accepted here: properties/);
		expect(() => parseCreateSnapshotInput({ dataset: 'vault', name: 'x', recursive: false, vmware_sync: true })).toThrow(InputError);
		expect(() => parseCreateSnapshotInput({ dataset: 'vault', name: 'x' })).toThrow(/recursive/);
	});

	it('refuses bad names and datasets', () => {
		for (const name of ['', 'has space', 'a@b', 'a/b', '-leading', 'x'.repeat(201)]) {
			expect(() => parseCreateSnapshotInput({ dataset: 'vault', name, recursive: false })).toThrow(InputError);
		}
		expect(() => parseCreateSnapshotInput({ dataset: 'vault@x', name: 'n', recursive: false })).toThrow(/dataset/);
		expect(() => parseCreateSnapshotInput({ dataset: '/mnt/vault', name: 'n', recursive: false })).toThrow(/dataset/);
	});

	it('deletes full snapshot names of one dataset, without duplicates', () => {
		expect(parseDeleteSnapshotsInput({ names: ['minivault/nvr_frigate@auto-2026-09-22_10-00', 'minivault/nvr_frigate@auto-2026-09-22_11-00'] })).toEqual({
			dataset: 'minivault/nvr_frigate',
			names: ['minivault/nvr_frigate@auto-2026-09-22_10-00', 'minivault/nvr_frigate@auto-2026-09-22_11-00']
		});
		expect(() => parseDeleteSnapshotsInput({ names: [] })).toThrow(/at least one/);
		expect(() => parseDeleteSnapshotsInput({ names: ['vault'] })).toThrow(/Not a snapshot name/);
		expect(() => parseDeleteSnapshotsInput({ names: ['vault@a@b'] })).toThrow(/Not a snapshot name/);
		expect(() => parseDeleteSnapshotsInput({ names: ['vault@a', 'vault@a'] })).toThrow(/twice/);
		expect(() => parseDeleteSnapshotsInput({ names: ['vault@a', 'minivault@a'] })).toThrow(/one dataset/);
		expect(() => parseDeleteSnapshotsInput({ names: Array.from({ length: MAX_DELETE + 1 }, (_, i) => `vault@s${i}`) })).toThrow(/at most/);
		expect(() => parseDeleteSnapshotsInput({ names: ['vault@a'], recursive: true })).toThrow(/Not accepted here: recursive/);
	});

	it('allows create, delete and rollback on the write connection, nothing else about snapshots, and keeps reads apart', () => {
		expect(isWriteMethod('pool.snapshot.create')).toBe(true);
		expect(isWriteMethod('pool.snapshot.delete')).toBe(true);
		expect(isWriteMethod('pool.snapshot.rollback')).toBe(true);
		for (const m of ['pool.snapshot.clone', 'pool.snapshot.rename', 'pool.snapshot.hold', 'pool.snapshot.release', 'pool.snapshot.update']) expect(isWriteMethod(m)).toBe(false);
		expect(isReadMethod('pool.snapshot.create')).toBe(false);
		expect(isReadMethod('pool.snapshot.rollback')).toBe(false);
	});

	it('rolls back one snapshot by name, once the dataset name is typed again', () => {
		expect(parseRollbackInput({ name: 'minivault/remora-scratch@manual-1', confirm: 'minivault/remora-scratch' })).toEqual({
			dataset: 'minivault/remora-scratch',
			name: 'minivault/remora-scratch@manual-1'
		});
		expect(() => parseRollbackInput({ name: 'minivault/remora-scratch@manual-1' })).toThrow(/Type the dataset name/);
		expect(() => parseRollbackInput({ name: 'minivault/remora-scratch@manual-1', confirm: 'minivault/other' })).toThrow(/Type the dataset name/);
		expect(() => parseRollbackInput({ name: 'minivault/remora-scratch@manual-1', confirm: 'manual-1' })).toThrow(/Type the dataset name/);
	});

	it('refuses options, bad names, pools and system datasets', () => {
		const ok = { name: 'minivault/remora-scratch@manual-1', confirm: 'minivault/remora-scratch' };
		for (const extra of [{ recursive: true }, { force: true }, { recursive_clones: true }, { recursive_rollback: true }, { options: {} }]) {
			expect(() => parseRollbackInput({ ...ok, ...extra })).toThrow(/Not accepted here/);
		}
		expect(() => parseRollbackInput({ confirm: 'x' })).toThrow(/Pick a snapshot/);
		expect(() => parseRollbackInput({ name: 'minivault/remora-scratch', confirm: 'minivault/remora-scratch' })).toThrow(/Not a snapshot name/);
		expect(() => parseRollbackInput({ name: 'minivault/a@b@c', confirm: 'minivault/a' })).toThrow(/Not a snapshot name/);
		expect(() => parseRollbackInput({ name: 'minivault@manual-1', confirm: 'minivault' })).toThrow(/never rolls back a pool/);
		expect(() => parseRollbackInput({ name: 'vault/.system/cores@x', confirm: 'vault/.system/cores' })).toThrow(/system datasets/);
		expect(() => parseRollbackInput({ name: 'vault/ix-apps/x@y', confirm: 'vault/ix-apps/x' })).toThrow(/system datasets/);
		expect(() => parseRollbackInput(null)).toThrow(InputError);
	});

	it('only goes back to the newest snapshot', () => {
		const list = [{ name: 'a/b@3' }, { name: 'a/b@2' }, { name: 'a/b@1' }];
		expect(rollbackBlocked('a/b@3', list)).toBeNull();
		expect(rollbackBlocked('a/b@2', list)).toMatch(/1 newer snapshot would be destroyed/);
		expect(rollbackBlocked('a/b@1', list)).toMatch(/2 newer snapshots would be destroyed/);
		expect(rollbackBlocked('a/b@9', list)).toMatch(/no longer there/);
		expect(rollbackBlocked('a/b@1', [])).toMatch(/no longer there/);
	});
});

describe('snapshot writes against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('pool.snapshot.create', ([data]) => ({ name: `${(data as { dataset: string }).dataset}@${(data as { name: string }).name}` }));
		server.handlers.set('pool.snapshot.delete', () => true);
		server.handlers.set('pool.snapshot.rollback', () => null);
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

	it('creates with exactly dataset, name and recursive', async () => {
		await createSnapshot(writer, actor, { dataset: 'minivault/remora-scratch', name: 'manual-1', recursive: true });
		expect(server.calls.at(-1)).toEqual({ method: 'pool.snapshot.create', params: [{ dataset: 'minivault/remora-scratch', name: 'manual-1', recursive: true }] });
		expect(audit.at(-1)).toContain(`"target":"snapshot minivault/remora-scratch@manual-1 (and the datasets below it)","outcome":"ok"`);
	});

	it('deletes one snapshot by name, with no options (so never recursively)', async () => {
		await deleteSnapshot(writer, actor, 'minivault/remora-scratch@manual-1');
		expect(server.calls.at(-1)).toEqual({ method: 'pool.snapshot.delete', params: ['minivault/remora-scratch@manual-1'] });
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok']);
	});

	it('rolls back with the snapshot name and no options, and audits it', async () => {
		await rollbackSnapshot(writer, actor, 'minivault/remora-scratch@manual-1');
		expect(server.calls.at(-1)).toEqual({ method: 'pool.snapshot.rollback', params: ['minivault/remora-scratch@manual-1'] });
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok']);
		expect(audit.at(-1)).toContain('"target":"rollback to minivault/remora-scratch@manual-1"');
	});

	it('does not call TrueNAS when the audit entry cannot be written', async () => {
		setAuditSink(() => {
			throw new Error('disk full');
		});
		const before = server.calls.length;
		await expect(rollbackSnapshot(writer, actor, 'minivault/remora-scratch@manual-1')).rejects.toThrow();
		expect(server.calls.length).toBe(before);
	});
});
