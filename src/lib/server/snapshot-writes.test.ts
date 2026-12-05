import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { InputError } from './shares.ts';
import {
	cloneBlocked,
	cloneSnapshot,
	createSnapshot,
	deleteSnapshot,
	MAX_DELETE,
	parseCloneInput,
	parseCreateSnapshotInput,
	parseDeleteSnapshotsInput,
	parseRollbackInput,
	rollbackBlocked,
	rollbackSnapshot
} from './snapshot-writes.ts';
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

	it('allows create, delete, rollback and clone on the write connection, nothing else about snapshots, and keeps reads apart', () => {
		expect(isWriteMethod('pool.snapshot.create')).toBe(true);
		expect(isWriteMethod('pool.snapshot.delete')).toBe(true);
		expect(isWriteMethod('pool.snapshot.rollback')).toBe(true);
		expect(isWriteMethod('pool.snapshot.clone')).toBe(true);
		for (const m of ['pool.snapshot.rename', 'pool.snapshot.hold', 'pool.snapshot.release', 'pool.snapshot.update', 'pool.dataset.promote']) expect(isWriteMethod(m)).toBe(false);
		expect(isReadMethod('pool.snapshot.clone')).toBe(false);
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

	it('clones a snapshot to a new name under a dataset of the same pool', () => {
		expect(parseCloneInput({ name: 'minivault/remora-scratch@manual-1', parent: 'minivault/remora-scratch', newName: 'copy-1' })).toEqual({
			snapshot: 'minivault/remora-scratch@manual-1',
			dataset: 'minivault/remora-scratch',
			parent: 'minivault/remora-scratch',
			target: 'minivault/remora-scratch/copy-1'
		});
		// the parent may be anywhere in the pool, including the pool itself
		expect(parseCloneInput({ name: 'minivault/a@s', parent: 'minivault', newName: 'b' }).target).toBe('minivault/b');
	});

	it('refuses other pools, options, bad names and system datasets for a clone', () => {
		const ok = { name: 'minivault/a@s', parent: 'minivault', newName: 'b' };
		for (const extra of [{ dataset_properties: { mountpoint: '/x' } }, { recursive: true }, { promote: true }, { dataset_dst: 'vault/x' }]) {
			expect(() => parseCloneInput({ ...ok, ...extra })).toThrow(/Not accepted here/);
		}
		expect(() => parseCloneInput({ ...ok, parent: 'vault/x' })).toThrow("stays in the pool of its snapshot (minivault)");
		expect(() => parseCloneInput({ ...ok, parent: 'vault' })).toThrow(/stays in the pool/);
		for (const newName of ['', 'a/b', 'has space', '.hidden', '-x', 'a@b', 'x'.repeat(129)]) expect(() => parseCloneInput({ ...ok, newName })).toThrow(InputError);
		expect(() => parseCloneInput({ ...ok, newName: undefined })).toThrow(InputError);
		expect(() => parseCloneInput({ ...ok, parent: 'minivault/x y' })).toThrow(/Pick the dataset/);
		expect(() => parseCloneInput({ ...ok, parent: 'minivault/.system' })).toThrow(/system datasets/);
		expect(() => parseCloneInput({ ...ok, parent: 'minivault/ix-apps' })).toThrow(/system datasets/);
		expect(() => parseCloneInput({ ...ok, name: 'minivault/.system/cores@s' })).toThrow(/system datasets/);
		expect(() => parseCloneInput({ ...ok, name: 'minivault/a' })).toThrow(/Not a snapshot name/);
		expect(() => parseCloneInput({ ...ok, name: 'minivault/a@b@c' })).toThrow(/Not a snapshot name/);
		expect(() => parseCloneInput({ parent: 'minivault', newName: 'b' })).toThrow(/Pick a snapshot/);
		expect(() => parseCloneInput([])).toThrow(InputError);
	});

	it('does not clone from or into a blocked or encrypted dataset', () => {
		const fine = { name: 'a/b', encrypted: false, edit_blocked: null };
		expect(cloneBlocked(fine, { ...fine, name: 'a' })).toBeNull();
		expect(cloneBlocked({ ...fine, encrypted: true }, fine)).toContain("a/b is encrypted");
		expect(cloneBlocked(fine, { name: 'a/c', encrypted: true, edit_blocked: null })).toContain("a/c is encrypted");
		expect(cloneBlocked({ ...fine, edit_blocked: 'It is locked.' }, fine)).toContain("a/b: It is locked");
		expect(cloneBlocked(fine, { name: 'a/c', encrypted: false, edit_blocked: 'Only filesystems can be changed here, not volumes.' })).toContain("a/c: Only filesystems");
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
		server.handlers.set('pool.snapshot.clone', () => true);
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

	it('clones with exactly the snapshot and the new dataset, no properties, and audits it', async () => {
		await cloneSnapshot(writer, actor, parseCloneInput({ name: 'minivault/remora-scratch@manual-1', parent: 'minivault/remora-scratch', newName: 'copy-1' }));
		expect(server.calls.at(-1)).toEqual({
			method: 'pool.snapshot.clone',
			params: [{ snapshot: 'minivault/remora-scratch@manual-1', dataset_dst: 'minivault/remora-scratch/copy-1' }]
		});
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok']);
		expect(audit.at(-1)).toContain('"target":"clone minivault/remora-scratch@manual-1 to minivault/remora-scratch/copy-1"');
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
