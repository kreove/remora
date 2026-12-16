import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { parseReplicationActionInput, replicationActionBlocked, runReplicationAction } from './replication-writes.ts';
import { toTask } from './replication.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import type { ReplicationTask } from '../replication.ts';

const task = (over: Record<string, unknown> = {}): ReplicationTask =>
	toTask({ id: 4, name: 'a to b', enabled: true, direction: 'PUSH', transport: 'SSH', source_datasets: ['a/x'], target_dataset: 'b/x', auto: true, retention_policy: 'SOURCE', state: { state: 'FINISHED' }, ...over })!;

describe('parseReplicationActionInput', () => {
	it('takes an action and an id, nothing else', () => {
		expect(parseReplicationActionInput({ action: 'replication-run', id: 4 })).toEqual({ action: 'replication-run', id: 4 });
		expect(() => parseReplicationActionInput({ action: 'replication-run', id: 4, options: {} })).toThrow(/Not accepted here: options/);
		expect(() => parseReplicationActionInput({ action: 'replication-update', id: 4 })).toThrow(/Unknown replication action/);
		expect(() => parseReplicationActionInput({ action: 'replication-delete', id: 4 })).toThrow(/Unknown replication action/);
		expect(() => parseReplicationActionInput({ action: 'replication-run', id: '4' })).toThrow(/Pick a replication task/);
		expect(() => parseReplicationActionInput({ action: 'replication-run' })).toThrow(/Pick a replication task/);
	});
});

describe('replicationActionBlocked', () => {
	const run = { action: 'replication-run', id: 4 } as const;
	const on = { action: 'replication-enable', id: 4 } as const;
	const off = { action: 'replication-disable', id: 4 } as const;
	it('runs an enabled task that is not running', () => {
		expect(replicationActionBlocked(run, [task()])).toBeNull();
		expect(replicationActionBlocked(run, [task({ enabled: false })])).toMatch(/switched off/);
		expect(replicationActionBlocked(run, [task({ state: { state: 'RUNNING' } })])).toMatch(/running already/);
		expect(replicationActionBlocked(run, [task({ job: { id: 9, state: 'RUNNING' } })])).toMatch(/running already/);
	});
	it('never runs a task that may start over from scratch', () => {
		expect(replicationActionBlocked(run, [task({ allow_from_scratch: true })])).toMatch(/start over from scratch/);
	});
	it('switches on only a task that is off, and off only one that is on and idle', () => {
		expect(replicationActionBlocked(on, [task({ enabled: false })])).toBeNull();
		expect(replicationActionBlocked(on, [task()])).toMatch(/on already/);
		expect(replicationActionBlocked(off, [task()])).toBeNull();
		expect(replicationActionBlocked(off, [task({ enabled: false })])).toMatch(/off already/);
		expect(replicationActionBlocked(off, [task({ state: { state: 'RUNNING' } })])).toMatch(/wait until/);
	});
	it('refuses a missing task and an unreadable list', () => {
		expect(replicationActionBlocked(run, [])).toMatch(/gone/);
		expect(replicationActionBlocked(run, null)).toMatch(/could not be read/);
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
		server.handlers.set('replication.run', () => 321);
		server.handlers.set('replication.update', () => ({ id: 4 }));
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

	it('runs with the id only and audits the task name', async () => {
		const job = await runReplicationAction(writer, actor, { action: 'replication-run', id: 4 }, { name: 'a to b' });
		expect(job).toBe(321);
		expect(server.calls.filter((c) => c.method === 'replication.run')).toEqual([{ method: 'replication.run', params: [4] }]);
		expect(audit.map((l) => JSON.parse(l.slice(8)).target)).toContain('run replication task a to b');
	});

	it('sends enabled and nothing else when switching on or off', async () => {
		await runReplicationAction(writer, actor, { action: 'replication-enable', id: 4 }, { name: 'a to b' });
		await runReplicationAction(writer, actor, { action: 'replication-disable', id: 4 }, { name: 'a to b' });
		expect(server.calls.filter((c) => c.method === 'replication.update').map((c) => c.params)).toEqual([[4, { enabled: true }], [4, { enabled: false }]]);
		const targets = audit.map((l) => JSON.parse(l.slice(8)).target);
		expect(targets).toContain('switch on replication task a to b');
		expect(targets).toContain('switch off replication task a to b');
	});
});

describe('allowlist', () => {
	it('allows run and update as writes only, and no other way to change a task', () => {
		for (const m of ['replication.run', 'replication.update']) {
			expect(isWriteMethod(m)).toBe(true);
			expect(isReadMethod(m)).toBe(false);
		}
		for (const m of ['replication.delete', 'replication.restore', 'replication.run_onetime', 'replication.config.update']) expect(isWriteMethod(m), m).toBe(false);
	});
});
