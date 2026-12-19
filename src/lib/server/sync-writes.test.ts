import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { parseSyncActionInput, runSyncAction, syncActionBlocked } from './sync-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import type { SyncTask } from '../sync-tasks.ts';

const task = (over: Partial<SyncTask> = {}): SyncTask => ({ kind: 'cloud', id: 2, name: 'photos', enabled: true, path: '/mnt/a/photos', direction: 'PUSH', remote: 'b/x on B2', schedule: 'daily at 00:00', mode: 'copy (never deletes)', options: [], locked: false, job: null, removesFiles: false, rsync: null, ...over });
const job = (state: string) => ({ state, percent: null, description: null, startedAt: null, finishedAt: null, error: null });

describe('parseSyncActionInput', () => {
	it('takes an action, a kind, an id and an optional tick, nothing else', () => {
		expect(parseSyncActionInput({ action: 'sync-run', kind: 'cloud', id: 2 })).toEqual({ action: 'sync-run', kind: 'cloud', id: 2, acceptDeletes: false });
		expect(parseSyncActionInput({ action: 'sync-run', kind: 'rsync', id: 2, acceptDeletes: true }).acceptDeletes).toBe(true);
		expect(() => parseSyncActionInput({ action: 'sync-run', kind: 'cloud', id: 2, dry_run: true })).toThrow(/Not accepted here: dry_run/);
		expect(() => parseSyncActionInput({ action: 'sync-delete', kind: 'cloud', id: 2 })).toThrow(/Unknown task action/);
		expect(() => parseSyncActionInput({ action: 'sync-run', kind: 'ftp', id: 2 })).toThrow(/cloud sync or an rsync/);
		expect(() => parseSyncActionInput({ action: 'sync-run', kind: 'cloud', id: '2' })).toThrow(/Pick a task/);
		expect(() => parseSyncActionInput({ action: 'sync-run', kind: 'cloud', id: 2, acceptDeletes: 'yes' })).toThrow(/on or off/);
	});
});

describe('syncActionBlocked', () => {
	const run = { action: 'sync-run', kind: 'cloud', id: 2, acceptDeletes: false } as const;
	const on = { ...run, action: 'sync-enable' } as const;
	const off = { ...run, action: 'sync-disable' } as const;
	it('runs an enabled, idle task on an unlocked dataset', () => {
		expect(syncActionBlocked(run, [task()])).toBeNull();
		expect(syncActionBlocked(run, [task({ enabled: false })])).toMatch(/switched off/);
		expect(syncActionBlocked(run, [task({ job: job('RUNNING') })])).toMatch(/running already/);
		expect(syncActionBlocked(run, [task({ job: job('WAITING') })])).toMatch(/running already/);
		expect(syncActionBlocked(run, [task({ job: job('FAILED') })])).toBeNull();
		expect(syncActionBlocked(run, [task({ locked: true })])).toMatch(/locked/);
	});
	it('runs a task that deletes files only with the tick', () => {
		expect(syncActionBlocked(run, [task({ removesFiles: true })])).toMatch(/deletes files/);
		expect(syncActionBlocked({ ...run, acceptDeletes: true }, [task({ removesFiles: true })])).toBeNull();
	});
	it('switches on only a task that is off, and off only one that is on and idle', () => {
		expect(syncActionBlocked(on, [task({ enabled: false })])).toBeNull();
		expect(syncActionBlocked(on, [task()])).toMatch(/on already/);
		expect(syncActionBlocked(off, [task()])).toBeNull();
		expect(syncActionBlocked(off, [task({ enabled: false })])).toMatch(/off already/);
		expect(syncActionBlocked(off, [task({ job: job('RUNNING') })])).toMatch(/running/);
	});
	it('refuses a missing task and an unreadable list', () => {
		expect(syncActionBlocked({ ...run, id: 9 }, [task()])).toMatch(/gone/);
		expect(syncActionBlocked(run, null)).toMatch(/could not be read/);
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
		server.handlers.set('cloudsync.sync', () => 601);
		server.handlers.set('rsynctask.run', () => 602);
		server.handlers.set('cloudsync.update', () => ({}));
		server.handlers.set('rsynctask.update', () => ({}));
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

	it('sends exactly the id, or the id and {enabled}, and audits the task name', async () => {
		const c = { kind: 'cloud', id: 2, acceptDeletes: false } as const;
		const r = { kind: 'rsync', id: 5, acceptDeletes: false } as const;
		expect(await runSyncAction(writer, actor, { ...c, action: 'sync-run' }, { name: 'photos' })).toBe(601);
		expect(await runSyncAction(writer, actor, { ...r, action: 'sync-run' }, { name: 'docs' })).toBe(602);
		expect(await runSyncAction(writer, actor, { ...c, action: 'sync-disable' }, { name: 'photos' })).toBeNull();
		expect(await runSyncAction(writer, actor, { ...r, action: 'sync-enable' }, { name: 'docs' })).toBeNull();
		const sent = server.calls.filter((x) => /^(cloudsync|rsynctask)\./.test(x.method)).map((x) => [x.method, x.params]);
		expect(sent).toEqual([
			['cloudsync.sync', [2]],
			['rsynctask.run', [5]],
			['cloudsync.update', [2, { enabled: false }]],
			['rsynctask.update', [5, { enabled: true }]]
		]);
		const targets = audit.map((l) => JSON.parse(l.slice(8)).target);
		expect(targets).toContain('run cloud sync task photos');
		expect(targets).toContain('switch on rsync task docs');
	});
});

describe('allowlist', () => {
	it('lists the four calls as writes and never a cloud sync create, delete, restore, abort or a one-time sync (rsync create and delete are tested in rsync-writes.test.ts)', () => {
		for (const m of ['cloudsync.sync', 'cloudsync.update', 'rsynctask.run', 'rsynctask.update']) {
			expect(isWriteMethod(m), m).toBe(true);
			expect(isReadMethod(m), m).toBe(false);
		}
		for (const m of ['cloudsync.create', 'cloudsync.delete', 'cloudsync.restore', 'cloudsync.abort', 'cloudsync.sync_onetime', 'cloudsync.credentials.create', 'cloudsync.list_buckets']) {
			expect(isWriteMethod(m), m).toBe(false);
		}
	});
});
