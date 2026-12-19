import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { InputError } from './shares.ts';
import { parseRestoreInput, replicationRestoreBlocked, runReplicationRestore } from './replication-restore.ts';
import { defaultRestoreName, defaultRestoreTarget, restoreNameProblem, restoreSourceProblem, restoreTargetProblem } from '../replication-restore.ts';
import type { ReplicationTask } from '../replication.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

function task(over: Partial<ReplicationTask> = {}): ReplicationTask {
	return {
		id: 4,
		name: 'scratch to file02',
		enabled: true,
		direction: 'PUSH',
		transport: 'SSH',
		peer: { credential: 'remora-to-file02', host: 'file02', port: 22, username: 'root' },
		sourceDatasets: ['minivault/remora-scratch'],
		targetDataset: 'tank/rk-scratch',
		recursive: false,
		exclude: [],
		auto: true,
		trigger: 'after its snapshot tasks run',
		snapshotTasks: [{ id: 14, dataset: 'minivault/remora-scratch', enabled: true }],
		namingSchemas: [],
		nameRegex: null,
		retention: 'same as the source',
		retentionPolicy: 'SOURCE',
		lifetimeValue: null,
		lifetimeUnit: null,
		cron: null,
		properties: true,
		fullReplication: false,
		readonly: 'SET',
		compression: null,
		speedLimit: null,
		retries: 5,
		encrypted: false,
		allowFromScratch: false,
		holdPending: false,
		state: { state: 'FINISHED', at: 1, lastSnapshot: null, error: null },
		run: null,
		...over
	};
}
const FREE = { parentUsable: true, targetExists: false };
const input = (over: Record<string, unknown> = {}) => ({ id: 4, name: 'Restore of scratch', targetDataset: 'minivault/restored', runNow: true, ...over });

describe('what can be restored from', () => {
	it('takes a push over SSH from one source that is not encrypted or running', () => {
		expect(restoreSourceProblem(task())).toBeNull();
	});
	it('refuses a pull, another transport, several sources, an encrypted task and a running one', () => {
		expect(restoreSourceProblem(task({ direction: 'PULL' }))).toMatch(/receives it/);
		expect(restoreSourceProblem(task({ transport: 'LOCAL' }))).toMatch(/over SSH/);
		expect(restoreSourceProblem(task({ transport: 'SSH+NETCAT' }))).toMatch(/over SSH/);
		expect(restoreSourceProblem(task({ sourceDatasets: ['a/b', 'a/c'] }))).toMatch(/several datasets/);
		expect(restoreSourceProblem(task({ encrypted: true }))).toMatch(/encrypts/);
		expect(restoreSourceProblem(task({ run: { state: 'RUNNING', percent: 1, description: null, startedAt: 1 } }))).toMatch(/running/);
	});
});

describe('names and the target', () => {
	it('suggests a name and a new dataset next to the source', () => {
		expect(defaultRestoreName(task())).toBe('Restore of scratch to file02');
		expect(defaultRestoreName(task({ name: 'x'.repeat(120) })).length).toBe(100);
		expect(defaultRestoreTarget(task())).toBe('minivault/remora-scratch-restored');
		expect(defaultRestoreTarget(task({ sourceDatasets: ['pool'] }))).toBe('');
	});
	it('judges the task name like an edit does', () => {
		expect(restoreNameProblem('', [])).toMatch(/Give/);
		expect(restoreNameProblem('x'.repeat(101), [])).toMatch(/at most 100/);
		expect(restoreNameProblem('a\nb', [])).toMatch(/control/);
		expect(restoreNameProblem('Clash', ['clash'])).toMatch(/exists already/);
		expect(restoreNameProblem(' ok ', ['other'])).toBeNull();
	});
	it('wants a new dataset below an existing filesystem', () => {
		expect(restoreTargetProblem('pool', null)).toMatch(/below a pool/);
		expect(restoreTargetProblem('a b/c', null)).toMatch(/letters/);
		expect(restoreTargetProblem('minivault/restored', null)).toBeNull();
		expect(restoreTargetProblem('minivault/restored', { parentUsable: true, targetExists: true })).toMatch(/exists already.*never does/);
		expect(restoreTargetProblem('minivault/restored', { parentUsable: false, targetExists: false })).toMatch(/minivault does not exist/);
		expect(restoreTargetProblem('minivault/restored', FREE)).toBeNull();
	});
});

describe('parsing', () => {
	it('takes the four keys and nothing else', () => {
		expect(parseRestoreInput(input({ name: '  n  ', targetDataset: ' a/b ' }))).toEqual({ id: 4, name: 'n', targetDataset: 'a/b', runNow: true });
		for (const extra of ['allow_from_scratch', 'allowFromScratch', 'force', 'recursive', 'direction', 'sshCredentials']) {
			expect(() => parseRestoreInput(input({ [extra]: true })), extra).toThrow(/Not accepted here/);
		}
	});
	it('refuses wrong types', () => {
		expect(() => parseRestoreInput(input({ id: '4' }))).toThrow(/Pick a replication task/);
		expect(() => parseRestoreInput(input({ id: -1 }))).toThrow(/Pick a replication task/);
		expect(() => parseRestoreInput(input({ name: 3 }))).toThrow(/name/);
		expect(() => parseRestoreInput(input({ targetDataset: null }))).toThrow(/dataset/);
		expect(() => parseRestoreInput(input({ runNow: 'yes' }))).toThrow(/true or false/);
		expect(() => parseRestoreInput(null)).toThrow(InputError);
	});
});

describe('blocked', () => {
	it('stops when the list could not be read or the task is gone', () => {
		expect(replicationRestoreBlocked(input(), null, FREE)).toMatch(/could not be read/);
		expect(replicationRestoreBlocked(input({ id: 9 }), [task()], FREE)).toMatch(/gone/);
	});
	it('checks the task, then the name, then the target', () => {
		expect(replicationRestoreBlocked(input(), [task({ direction: 'PULL' })], FREE)).toMatch(/receives it/);
		expect(replicationRestoreBlocked(input({ name: 'SCRATCH TO FILE02' }), [task()], FREE)).toMatch(/exists already/);
		expect(replicationRestoreBlocked(input(), [task()], { parentUsable: true, targetExists: true })).toMatch(/overwrite/);
		expect(replicationRestoreBlocked(input({ targetDataset: 'pool' }), [task()], null)).toMatch(/below a pool/);
		expect(replicationRestoreBlocked(input(), [task()], FREE)).toBeNull();
	});
});

describe('the allowlist', () => {
	it('lists restore for writes only, and still keeps run_onetime and the config out', () => {
		expect(isWriteMethod('replication.restore')).toBe(true);
		expect(isReadMethod('replication.restore')).toBe(false);
		for (const m of ['replication.run_onetime', 'replication.config.update', 'keychaincredential.delete']) expect(isWriteMethod(m), m).toBe(false);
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
		server.handlers.set('replication.restore', () => ({ id: 9, enabled: true }));
		server.handlers.set('replication.run', () => 1);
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

	const restore = (over: Record<string, unknown> = {}) => parseRestoreInput(input(over));

	it('sends the id, the new name and the new dataset and nothing else, then runs the new task', async () => {
		const r = await runReplicationRestore(writer, actor, task(), restore());
		expect(r).toMatchObject({ taskId: 9, warning: null });
		const calls = server.calls.filter((c) => c.method.startsWith('replication.'));
		expect(calls[0]).toEqual({ method: 'replication.restore', params: [4, { name: 'Restore of scratch', target_dataset: 'minivault/restored' }] });
		expect(calls[1]).toEqual({ method: 'replication.run', params: [9] });
		expect(server.calls.filter((c) => /snapshot|dataset|keychain|update|delete/.test(c.method))).toEqual([]);
		const lines = audit.map((l) => JSON.parse(l.slice(8)));
		expect(lines.map((l) => l.outcome)).toEqual(['requested', 'ok', 'requested', 'started', 'ok'].slice(0, lines.length));
		expect(lines[0].target).toBe('restore from replication task scratch to file02 into minivault/restored (as task Restore of scratch)');
	});

	it('does not run it when asked not to', async () => {
		const r = await runReplicationRestore(writer, actor, task(), restore({ runNow: false }));
		expect(r).toEqual({ taskId: 9, jobId: null, warning: null });
		expect(server.calls.some((c) => c.method === 'replication.run')).toBe(false);
	});

	it('says so, and starts nothing, when TrueNAS made the task switched off or did not say which', async () => {
		server.handlers.set('replication.restore', () => ({ id: 9, enabled: false }));
		expect((await runReplicationRestore(writer, actor, task(), restore())).warning).toMatch(/switched off/);
		server.handlers.set('replication.restore', () => ({}));
		const r = await runReplicationRestore(writer, actor, task(), restore());
		expect(r.taskId).toBeNull();
		expect(r.warning).toMatch(/did not say which/);
		expect(server.calls.some((c) => c.method === 'replication.run')).toBe(false);
	});

	it('keeps the task and reports a run that could not start', async () => {
		server.handlers.set('replication.run', () => {
			throw new Error('busy');
		});
		const r = await runReplicationRestore(writer, actor, task(), restore());
		expect(r.taskId).toBe(9);
		expect(r.warning).toMatch(/restore task was made, but the run could not be started/);
	});
});
