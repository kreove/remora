import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { InputError } from './shares.ts';
import { createSnapshot, deleteSnapshot, MAX_DELETE, parseCreateSnapshotInput, parseDeleteSnapshotsInput } from './snapshot-writes.ts';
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

	it('allows create and delete on the write connection, never rollback, and keeps reads apart', () => {
		expect(isWriteMethod('pool.snapshot.create')).toBe(true);
		expect(isWriteMethod('pool.snapshot.delete')).toBe(true);
		expect(isWriteMethod('pool.snapshot.rollback')).toBe(false);
		expect(isWriteMethod('pool.snapshot.clone')).toBe(false);
		expect(isReadMethod('pool.snapshot.create')).toBe(false);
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
});
