import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SnapshotRow } from '../live.ts';
import { setAuditSink } from './audit.ts';
import { keepBlocked, parseKeepInput, runKeep, snapshotNameProblem, type KeepInput } from './snapshot-keep-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const D = 'minivault/remora-scratch/a';
const row = (name: string, over: Partial<SnapshotRow> = {}): SnapshotRow => ({
	name: `${D}@${name}`,
	snapshotName: name,
	dataset: D,
	created: 1,
	used: 0,
	referenced: 0,
	expires: null,
	expiresBy: null,
	taskId: null,
	clones: [],
	holds: [],
	...over
});
const hold = (n = 's1'): KeepInput => ({ action: 'snapshot-hold', name: `${D}@${n}` });
const release = (n = 's1'): KeepInput => ({ action: 'snapshot-release', name: `${D}@${n}` });
const rename = (n = 's1', newName = 's9'): KeepInput => ({ action: 'snapshot-rename', name: `${D}@${n}`, newName });

describe('input', () => {
	it('takes a snapshot name, and for a rename the new name, and nothing else', () => {
		expect(parseKeepInput({ action: 'snapshot-hold', name: `${D}@s1` })).toEqual({ action: 'snapshot-hold', name: `${D}@s1` });
		expect(parseKeepInput({ action: 'snapshot-release', name: `${D}@s1` })).toEqual({ action: 'snapshot-release', name: `${D}@s1` });
		expect(parseKeepInput({ action: 'snapshot-rename', name: `${D}@s1`, newName: ' s2 ' })).toEqual({ action: 'snapshot-rename', name: `${D}@s1`, newName: 's2' });
		expect(() => parseKeepInput({ action: 'snapshot-hold', name: `${D}@s1`, recursive: true })).toThrow(/Not accepted here: recursive/);
		expect(() => parseKeepInput({ action: 'snapshot-rename', name: `${D}@s1`, newName: 's2', force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseKeepInput({ action: 'snapshot-hold', name: `${D}@s1`, newName: 's2' })).toThrow(/Not accepted here: newName/);
		expect(() => parseKeepInput({ action: 'snapshot-delete', name: `${D}@s1` })).toThrow(/Unknown snapshot action/);
		expect(() => parseKeepInput({ action: 'snapshot-hold', name: D })).toThrow(/Not a snapshot name/);
		expect(() => parseKeepInput({ action: 'snapshot-hold', name: 'minivault/.system/x@s' })).toThrow(/system datasets/);
		expect(() => parseKeepInput({ action: 'snapshot-rename', name: `${D}@s1`, newName: 'a b' })).toThrow(/letters, digits/);
		expect(() => parseKeepInput({ action: 'snapshot-rename', name: `${D}@s1`, newName: 's1' })).toThrow(/already/);
		expect(snapshotNameProblem('ok-1.2:3_x')).toBeNull();
		expect(snapshotNameProblem('a@b')).toMatch(/letters, digits/);
	});
});

describe('what stops a change', () => {
	it('holds a snapshot that is not held yet, and refuses one that is gone or held', () => {
		expect(keepBlocked(hold(), [row('s1')])).toBeNull();
		expect(keepBlocked(hold(), [row('s1', { holds: ['zettarepl'] })])).toBeNull();
		expect(keepBlocked(hold(), [row('s1', { holds: ['truenas'] })])).toMatch(/held already/);
		expect(keepBlocked(hold('nope'), [row('s1')])).toMatch(/no longer there/);
	});

	it('releases only a hold that TrueNAS placed itself', () => {
		expect(keepBlocked(release(), [row('s1', { holds: ['truenas'] })])).toBeNull();
		expect(keepBlocked(release(), [row('s1')])).toMatch(/not held/);
		expect(keepBlocked(release(), [row('s1', { holds: ['zettarepl'] })])).toMatch(/held by zettarepl/);
		expect(keepBlocked(release(), [row('s1', { holds: ['truenas', 'zettarepl'] })])).toMatch(/held by zettarepl as well/);
	});

	it('renames an ordinary snapshot to a free name, and not one a task made or something holds', () => {
		expect(keepBlocked(rename(), [row('s1')])).toBeNull();
		expect(keepBlocked(rename(), [row('s1', { holds: ['truenas'] })])).toBeNull();
		expect(keepBlocked(rename(), [row('s1'), row('s9')])).toMatch(/exists already/);
		expect(keepBlocked(rename(), [row('s1', { taskId: 4, expiresBy: 'task' })])).toMatch(/Periodic snapshot task 4/);
		expect(keepBlocked(rename(), [row('s1', { holds: ['zettarepl'] })])).toMatch(/held by zettarepl/);
		expect(keepBlocked(rename('gone'), [row('s1')])).toMatch(/no longer there/);
	});
});

describe('against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		for (const m of ['pool.snapshot.hold', 'pool.snapshot.release', 'zfs.resource.snapshot.rename']) server.handlers.set(m, () => null);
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

	const sent = (method: string) => server.calls.filter((c) => c.method === method);

	it('sends a hold and a release with the name and recursive off, nothing else', async () => {
		await runKeep(writer, actor, hold());
		await runKeep(writer, actor, release());
		expect(sent('pool.snapshot.hold')).toEqual([{ method: 'pool.snapshot.hold', params: [`${D}@s1`, { recursive: false }] }]);
		expect(sent('pool.snapshot.release')).toEqual([{ method: 'pool.snapshot.release', params: [`${D}@s1`, { recursive: false }] }]);
		expect(audit.map((l) => JSON.parse(l.slice(8)).target)).toEqual([`hold snapshot ${D}@s1`, `hold snapshot ${D}@s1`, `release the hold on snapshot ${D}@s1`, `release the hold on snapshot ${D}@s1`]);
	});

	it('sends a rename as the two whole snapshot names, never recursive', async () => {
		await runKeep(writer, actor, rename());
		expect(sent('zfs.resource.snapshot.rename')).toEqual([{ method: 'zfs.resource.snapshot.rename', params: [{ current_name: `${D}@s1`, new_name: `${D}@s9` }] }]);
		expect(audit.at(-1)).toContain(`rename snapshot ${D}@s1 to s9`);
	});
});

describe('allowlist', () => {
	it('allows hold, release and rename on the write connection only, and not update', () => {
		for (const m of ['pool.snapshot.hold', 'pool.snapshot.release', 'zfs.resource.snapshot.rename']) {
			expect(isWriteMethod(m)).toBe(true);
			expect(isReadMethod(m)).toBe(false);
		}
		for (const m of ['pool.snapshot.update', 'pool.snapshot.rename', 'zfs.resource.snapshot.destroy', 'zfs.resource.snapshot.rollback']) expect(isWriteMethod(m)).toBe(false);
	});
});
