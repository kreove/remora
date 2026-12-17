import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { InputError } from './shares.ts';
import { parseReplicationDeleteInput, parseReplicationEditInput, replicationDeleteBlocked, replicationEditBlocked, runReplicationDelete, runReplicationEdit } from './replication-edit.ts';
import { changedFields, deleteProblem, editProblem, retentionMayRemove, retentionOf, updateParams, type ReplicationEditInput } from '../replication-edit.ts';
import type { ReplicationTask } from '../replication.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { toTask } from './replication.ts';
import { Writer } from './writer.ts';

const DAILY = { minute: '0', hour: '0', dom: '*', month: '*', dow: '*', begin: '00:00', end: '23:59' };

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
const scheduled = (over: Partial<ReplicationTask> = {}) => task({ snapshotTasks: [], cron: { ...DAILY }, trigger: 'daily at 00:00', ...over });

describe('toTask carries the retention and schedule it needs for the form', () => {
	it('reads policy, lifetime and cron', () => {
		const t = toTask({ id: 1, name: 'x', retention_policy: 'CUSTOM', lifetime_value: 2, lifetime_unit: 'WEEK', schedule: { ...DAILY } });
		expect(t).toMatchObject({ retentionPolicy: 'CUSTOM', lifetimeValue: 2, lifetimeUnit: 'WEEK', cron: DAILY });
		expect(toTask({ id: 1, name: 'x', schedule: null })?.cron).toBeNull();
	});
});

describe('retention', () => {
	it('knows when a change may remove snapshots from the target', () => {
		const src = { policy: 'SOURCE' } as const;
		const none = { policy: 'NONE' } as const;
		const wk2 = { policy: 'CUSTOM', value: 2, unit: 'WEEK' } as const;
		expect(retentionMayRemove(src, src)).toBe(false);
		expect(retentionMayRemove(src, none)).toBe(false);
		expect(retentionMayRemove(none, src)).toBe(true);
		expect(retentionMayRemove(none, wk2)).toBe(true);
		expect(retentionMayRemove(src, wk2)).toBe(true);
		expect(retentionMayRemove(wk2, { policy: 'CUSTOM', value: 3, unit: 'WEEK' })).toBe(false);
		expect(retentionMayRemove(wk2, { policy: 'CUSTOM', value: 14, unit: 'DAY' })).toBe(false);
		expect(retentionMayRemove(wk2, { policy: 'CUSTOM', value: 1, unit: 'WEEK' })).toBe(true);
		expect(retentionMayRemove(wk2, src)).toBe(true);
	});

	it('reads the task\'s own setting', () => {
		expect(retentionOf(task())).toEqual({ policy: 'SOURCE' });
		expect(retentionOf(task({ retentionPolicy: 'CUSTOM', lifetimeValue: 3, lifetimeUnit: 'DAY' }))).toEqual({ policy: 'CUSTOM', value: 3, unit: 'DAY' });
		expect(retentionOf(task({ retentionPolicy: 'NONE' }))).toEqual({ policy: 'NONE' });
	});
});

describe('editProblem', () => {
	const others = ['other task'];
	it('accepts a rename and refuses a clash, an empty or a long name', () => {
		expect(editProblem({ id: 4, name: 'new name' }, task(), others)).toBeNull();
		expect(editProblem({ id: 4, name: 'Other Task' }, task(), others)).toMatch(/exists already/);
		expect(editProblem({ id: 4, name: '  ' }, task(), others)).toMatch(/Give the task a name/);
		expect(editProblem({ id: 4, name: 'x'.repeat(101) }, task(), others)).toMatch(/at most 100/);
		expect(editProblem({ id: 4, name: 'a\nb' }, task(), others)).toMatch(/control/);
		expect(editProblem({ id: 4, name: 'scratch to file02' }, task(), others)).toBe('Nothing to change.');
	});

	it('gives a task bound to snapshot tasks no schedule of its own', () => {
		expect(editProblem({ id: 4, schedule: { ...DAILY } }, task(), others)).toMatch(/no schedule of its own/);
		expect(editProblem({ id: 4, auto: false }, task(), others)).toBeNull();
	});

	it('needs a schedule for an automatic task without snapshot tasks, and checks it', () => {
		expect(editProblem({ id: 4, auto: true }, scheduled({ auto: false, cron: null }), others)).toMatch(/needs a schedule/);
		expect(editProblem({ id: 4, auto: true, schedule: { ...DAILY } }, scheduled({ auto: false, cron: null }), others)).toBeNull();
		expect(editProblem({ id: 4, schedule: { ...DAILY, hour: '25' } }, scheduled(), others)).toMatch(/hour/);
		expect(editProblem({ id: 4, auto: false, schedule: { ...DAILY } }, scheduled(), others)).toMatch(/automatic task/);
		expect(editProblem({ id: 4, schedule: { ...DAILY, hour: '3' } }, scheduled(), others)).toBeNull();
	});

	it('needs the tick when the new retention can remove snapshots', () => {
		const none = task({ retentionPolicy: 'NONE', retention: 'keeps all on the target' });
		expect(editProblem({ id: 4, retention: { policy: 'SOURCE' } }, none, others)).toMatch(/Tick the box/);
		expect(editProblem({ id: 4, retention: { policy: 'SOURCE' }, acceptRetention: true }, none, others)).toBeNull();
		expect(editProblem({ id: 4, retention: { policy: 'NONE' } }, task(), others)).toBeNull();
		expect(editProblem({ id: 4, retention: { policy: 'CUSTOM', value: 0, unit: 'DAY' }, acceptRetention: true }, task(), others)).toMatch(/whole number/);
		expect(editProblem({ id: 4, retention: { policy: 'CUSTOM', value: 3 }, acceptRetention: true }, task(), others)).toMatch(/unit/);
	});

	it('limits compression and speed to SSH and checks the numbers', () => {
		expect(editProblem({ id: 4, compression: 'LZ4' }, task({ transport: 'LOCAL' }), others)).toMatch(/only work for tasks that send over SSH/);
		expect(editProblem({ id: 4, compression: 'LZ4', speedLimit: 1_000_000 }, task(), others)).toBeNull();
		expect(editProblem({ id: 4, compression: 'ZSTD' as never }, task(), others)).toMatch(/LZ4, PIGZ or PLZIP/);
		expect(editProblem({ id: 4, speedLimit: 0 }, task(), others)).toMatch(/positive/);
		expect(editProblem({ id: 4, retries: 0 }, task(), others)).toMatch(/1 to 100/);
		expect(editProblem({ id: 4, retries: 2.5 }, task(), others)).toMatch(/1 to 100/);
		expect(editProblem({ id: 4, readonly: 'NO' as never }, task(), others)).toMatch(/SET, REQUIRE or IGNORE/);
	});
});

describe('updateParams sends only what changes', () => {
	it('is empty fields for values that already hold', () => {
		const t = task();
		const same: ReplicationEditInput = { id: 4, name: t.name, auto: true, retention: { policy: 'SOURCE' }, readonly: 'SET', compression: null, speedLimit: null, retries: 5, holdPending: false };
		expect(updateParams(same, t)).toEqual({});
		expect(changedFields(same, t)).toEqual([]);
	});

	it('names the fields and carries their values', () => {
		const t = scheduled();
		const p = updateParams({ id: 4, name: ' renamed ', retention: { policy: 'CUSTOM', value: 3, unit: 'MONTH' }, readonly: 'IGNORE', compression: 'LZ4', speedLimit: 5_242_880, retries: 3, holdPending: true, schedule: { ...DAILY, hour: '3' } }, t);
		expect(p).toEqual({
			name: 'renamed',
			schedule: { ...DAILY, hour: '3' },
			retention_policy: 'CUSTOM',
			lifetime_value: 3,
			lifetime_unit: 'MONTH',
			readonly: 'IGNORE',
			compression: 'LZ4',
			speed_limit: 5_242_880,
			retries: 3,
			hold_pending_snapshots: true
		});
	});

	it('clears the lifetime when leaving a custom retention, and the schedule when switching off', () => {
		expect(updateParams({ id: 4, retention: { policy: 'NONE' } }, task({ retentionPolicy: 'CUSTOM', lifetimeValue: 2, lifetimeUnit: 'WEEK' }))).toEqual({ retention_policy: 'NONE', lifetime_value: null, lifetime_unit: null });
		expect(updateParams({ id: 4, auto: false }, scheduled())).toEqual({ auto: false, schedule: null });
		expect(updateParams({ id: 4, auto: false }, task())).toEqual({ auto: false });
		expect(updateParams({ id: 4, auto: true, schedule: { ...DAILY } }, scheduled({ auto: false, cron: null }))).toEqual({ auto: true, schedule: DAILY });
	});

	it('never carries a field of the route', () => {
		const p = updateParams({ id: 4, name: 'x', auto: false, readonly: 'REQUIRE' }, task());
		for (const k of ['source_datasets', 'target_dataset', 'direction', 'transport', 'ssh_credentials', 'allow_from_scratch', 'encryption', 'periodic_snapshot_tasks', 'enabled', 'id']) expect(p).not.toHaveProperty(k);
	});
});

describe('deleteProblem', () => {
	it('needs the typed name and no running job', () => {
		expect(deleteProblem(task(), 'scratch to file02')).toBeNull();
		expect(deleteProblem(task(), ' scratch to file02 ')).toBeNull();
		expect(deleteProblem(task(), 'nope')).toMatch(/Type the task's name/);
		expect(deleteProblem(task({ run: { state: 'RUNNING', percent: 10, description: null, startedAt: 1 } }), 'scratch to file02')).toMatch(/running/);
	});
});

describe('parse', () => {
	it('takes the id and the editable fields, nothing else', () => {
		expect(parseReplicationEditInput({ id: 4, name: 'n', auto: false, retries: 3, compression: null })).toEqual({ id: 4, name: 'n', auto: false, retries: 3, compression: null });
		for (const extra of ['allow_from_scratch', 'target_dataset', 'source_datasets', 'direction', 'enabled', 'encryption', 'ssh_credentials']) {
			expect(() => parseReplicationEditInput({ id: 4, [extra]: true }), extra).toThrow(/Not accepted here/);
		}
		expect(() => parseReplicationEditInput({ id: 4, schedule: { ...DAILY, extra: '1' } })).toThrow(InputError);
		expect(() => parseReplicationEditInput({ id: 4, schedule: { minute: '0' } })).toThrow(/needs/);
		expect(() => parseReplicationEditInput({ id: 4, retention: { policy: 'NOPE' } })).toThrow(/Pick how old/);
		expect(() => parseReplicationEditInput({ id: 4, retention: { policy: 'CUSTOM', value: '3', unit: 'DAY' } })).toThrow(/number/);
		expect(() => parseReplicationEditInput({ id: 4, retention: { policy: 'CUSTOM', value: 3, unit: 'DECADE' } })).toThrow(/unit/);
		expect(() => parseReplicationEditInput({ id: 4, auto: 'yes' })).toThrow(/true or false/);
		expect(() => parseReplicationEditInput({ id: 4, readonly: 'x' })).toThrow(/SET, REQUIRE/);
		expect(() => parseReplicationEditInput({ id: 4, compression: 'gzip' })).toThrow(/LZ4/);
		expect(() => parseReplicationEditInput({ id: 4, speedLimit: '5' })).toThrow(/number/);
		expect(() => parseReplicationEditInput({ id: -1 })).toThrow(/Pick a replication task/);
		expect(() => parseReplicationEditInput({})).toThrow(/Pick a replication task/);
		expect(() => parseReplicationEditInput(null)).toThrow(InputError);
	});

	it('takes the id and the typed name for a delete, nothing else', () => {
		expect(parseReplicationDeleteInput({ id: 4, confirm: 'x' })).toEqual({ id: 4, confirm: 'x' });
		expect(parseReplicationDeleteInput({ id: 4 })).toEqual({ id: 4, confirm: '' });
		expect(() => parseReplicationDeleteInput({ id: 4, confirm: 'x', force: true })).toThrow(/Not accepted here/);
		expect(() => parseReplicationDeleteInput({ id: 4, confirm: 3 })).toThrow(InputError);
	});
});

describe('blocked', () => {
	const running = task({ run: { state: 'RUNNING', percent: 1, description: null, startedAt: 1 } });
	it('stops an edit when the list could not be read, the task is gone or running', () => {
		expect(replicationEditBlocked({ id: 4, name: 'x' }, null)).toMatch(/could not be read/);
		expect(replicationEditBlocked({ id: 9, name: 'x' }, [task()])).toMatch(/gone/);
		expect(replicationEditBlocked({ id: 4, name: 'x' }, [running])).toMatch(/running/);
		expect(replicationEditBlocked({ id: 4, name: 'x' }, [task()])).toBeNull();
		expect(replicationEditBlocked({ id: 4, name: 'clash' }, [task(), task({ id: 5, name: 'Clash' })])).toMatch(/exists already/);
	});

	it('stops a delete the same way', () => {
		expect(replicationDeleteBlocked({ id: 4, confirm: 'scratch to file02' }, null)).toMatch(/could not be read/);
		expect(replicationDeleteBlocked({ id: 9, confirm: 'x' }, [task()])).toMatch(/gone/);
		expect(replicationDeleteBlocked({ id: 4, confirm: 'scratch to file02' }, [running])).toMatch(/running/);
		expect(replicationDeleteBlocked({ id: 4, confirm: 'wrong' }, [task()])).toMatch(/Type the task's name/);
		expect(replicationDeleteBlocked({ id: 4, confirm: 'scratch to file02' }, [task()])).toBeNull();
	});
});

describe('the allowlist', () => {
	it('lists update and delete for writes only, and keeps the rest of the replication methods out', () => {
		for (const m of ['replication.update', 'replication.delete']) {
			expect(isWriteMethod(m), m).toBe(true);
			expect(isReadMethod(m), m).toBe(false);
		}
		for (const m of ['replication.restore', 'replication.run_onetime', 'replication.config.update', 'keychaincredential.delete']) expect(isWriteMethod(m), m).toBe(false);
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
		server.handlers.set('replication.update', () => ({ id: 4 }));
		server.handlers.set('replication.delete', () => true);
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

	it('sends the id and only the changed fields, and audits field names without values', async () => {
		const fields = await runReplicationEdit(writer, actor, { id: 4, name: 'secret-looking name', retries: 3 }, task());
		expect(fields).toEqual(['name', 'retries']);
		expect(server.calls.at(-1)).toEqual({ method: 'replication.update', params: [4, { name: 'secret-looking name', retries: 3 }] });
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok']);
		expect(audit.at(-1)).toContain('"target":"change replication task scratch to file02 (name, retries)"');
	});

	it('deletes with the id and nothing else', async () => {
		await runReplicationDelete(writer, actor, task());
		expect(server.calls.at(-1)).toEqual({ method: 'replication.delete', params: [4] });
		expect(audit.at(-1)).toContain('"target":"delete replication task scratch to file02"');
		expect(server.calls.filter((c) => /snapshot|dataset|keychain/.test(c.method))).toEqual([]);
	});
});
