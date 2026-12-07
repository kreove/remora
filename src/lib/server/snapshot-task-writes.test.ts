import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SnapshotTask } from '../live.ts';
import { setAuditSink } from './audit.ts';
import { InputError } from './shares.ts';
import {
	createTask,
	deleteTask,
	parseDeleteTaskInput,
	planDeleteTask,
	lifetimeHours,
	parseCreateTaskInput,
	parseUpdateTaskInput,
	planCreateTask,
	planUpdateTask,
	retentionUnchanged,
	summarizeRetention,
	settingsOf,
	updateTask
} from './snapshot-task-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Blocked } from './user-writes.ts';
import { Writer } from './writer.ts';

const schedule = { minute: '0', hour: '2', dom: '*', month: '*', dow: '*', begin: '00:00', end: '23:59' };
const task = (extra: Record<string, unknown> = {}) =>
	({
		id: 7,
		dataset: 'minivault/remora-scratch',
		recursive: false,
		exclude: [],
		lifetime_value: 2,
		lifetime_unit: 'WEEK',
		naming_schema: 'auto-%Y-%m-%d_%H-%M',
		schedule,
		enabled: true,
		allow_empty: true,
		state: { state: 'FINISHED' },
		...extra
	}) as unknown as SnapshotTask;
const tasks = [task(), task({ id: 8, dataset: 'vault', recursive: true, exclude: ['vault/media'], naming_schema: 'weekly-%Y%m%d-%H%M' })];

describe('create input', () => {
	const ok = { dataset: 'minivault/remora-scratch', schedule };
	it('takes a dataset and a schedule and fills in TrueNAS’s own defaults', () => {
		expect(parseCreateTaskInput(ok)).toEqual({
			dataset: 'minivault/remora-scratch',
			recursive: false,
			exclude: [],
			lifetimeValue: 2,
			lifetimeUnit: 'WEEK',
			namingSchema: 'auto-%Y-%m-%d_%H-%M',
			schedule,
			allowEmpty: true,
			enabled: true
		});
	});
	it('takes every setting', () => {
		const full = parseCreateTaskInput({ ...ok, recursive: true, exclude: ['minivault/remora-scratch/tmp'], lifetimeValue: 3, lifetimeUnit: 'MONTH', namingSchema: 'm-%Y%m%d-%H%M', allowEmpty: false, enabled: false });
		expect(full).toMatchObject({ recursive: true, exclude: ['minivault/remora-scratch/tmp'], lifetimeValue: 3, lifetimeUnit: 'MONTH', namingSchema: 'm-%Y%m%d-%H%M', allowEmpty: false, enabled: false });
	});
	it('refuses anything else, bad datasets and bad settings', () => {
		for (const extra of [{ id: 1 }, { replicate: true }, { fixateRemovalDate: true }, { holdTag: 'x' }]) expect(() => parseCreateTaskInput({ ...ok, ...extra })).toThrow(/Not accepted here/);
		expect(() => parseCreateTaskInput({ schedule })).toThrow(/Pick a dataset/);
		expect(() => parseCreateTaskInput({ dataset: 'vault/.system', schedule })).toThrow(/system datasets/);
		expect(() => parseCreateTaskInput({ dataset: 'vault/ix-apps/x', schedule })).toThrow(/system datasets/);
		expect(() => parseCreateTaskInput({ dataset: 'vault@x', schedule })).toThrow(/Pick a dataset/);
		expect(() => parseCreateTaskInput({ dataset: ok.dataset })).toThrow(/Say when/);
		for (const lifetimeValue of [0, -1, 1.5, '2', 1000]) expect(() => parseCreateTaskInput({ ...ok, lifetimeValue })).toThrow(/whole number/);
		expect(() => parseCreateTaskInput({ ...ok, lifetimeUnit: 'DECADE' })).toThrow(/unit/);
		expect(() => parseCreateTaskInput({ ...ok, namingSchema: 'auto-%Y' })).toThrow(/must contain/);
		expect(() => parseCreateTaskInput({ ...ok, namingSchema: 'a/b-%Y-%m-%d_%H-%M' })).toThrow(/uses letters/);
		expect(() => parseCreateTaskInput({ ...ok, schedule: { ...schedule, minute: '99' } })).toThrow(/minute/);
		expect(() => parseCreateTaskInput({ ...ok, schedule: { ...schedule, bogus: '1' } })).toThrow(/Not accepted here: bogus/);
		expect(() => parseCreateTaskInput({ ...ok, schedule: { ...schedule, minute: 5 } })).toThrow(/must be text/);
		expect(() => parseCreateTaskInput({ ...ok, recursive: 'yes' })).toThrow(InputError);
	});
	it('only excludes below the dataset, and only when the datasets below are included', () => {
		expect(() => parseCreateTaskInput({ ...ok, exclude: ['minivault/remora-scratch/x'] })).toThrow(/only apply when/);
		expect(() => parseCreateTaskInput({ ...ok, recursive: true, exclude: ['minivault/other'] })).toThrow(/not below/);
		expect(() => parseCreateTaskInput({ ...ok, recursive: true, exclude: ['minivault/remora-scratch/x', 'minivault/remora-scratch/x'] })).toThrow(/twice/);
		expect(() => parseCreateTaskInput({ ...ok, recursive: true, exclude: 'x' })).toThrow(/list/);
	});
});

describe('create plan', () => {
	it('sends the settings in TrueNAS’s names', () => {
		const p = planCreateTask(parseCreateTaskInput({ dataset: 'minivault/downloads', schedule, lifetimeValue: 5, lifetimeUnit: 'DAY' }), tasks);
		expect(p.params).toEqual({ dataset: 'minivault/downloads', recursive: false, exclude: [], lifetime_value: 5, lifetime_unit: 'DAY', naming_schema: 'auto-%Y-%m-%d_%H-%M', schedule, allow_empty: true, enabled: true });
		expect(p.target).toBe('snapshot task for minivault/downloads');
	});
	it('refuses a second task with the same dataset and naming schema, but allows another schema', () => {
		expect(() => planCreateTask(parseCreateTaskInput({ dataset: 'minivault/remora-scratch', schedule }), tasks)).toThrow(/already has task 7/);
		expect(() => planCreateTask(parseCreateTaskInput({ dataset: 'minivault/remora-scratch', schedule, namingSchema: 'hourly-%Y%m%d-%H%M' }), tasks)).not.toThrow();
	});
});

describe('update input', () => {
	it('takes the fields that change and the three flags, nothing else', () => {
		expect(parseUpdateTaskInput({ id: 7, lifetimeValue: 4 })).toEqual({ id: 7, changes: { lifetimeValue: 4 }, fixateRemovalDate: true, acceptRetentionChange: false, acceptShortening: false });
		expect(parseUpdateTaskInput({ id: 7, enabled: false, fixateRemovalDate: false, acceptRetentionChange: true })).toMatchObject({ fixateRemovalDate: false, acceptRetentionChange: true });
		for (const extra of [{ dataset: 'x/y' }, { delete: true }, { run: true }, { id2: 1 }]) expect(() => parseUpdateTaskInput({ id: 7, ...extra })).toThrow(/Not accepted here/);
		expect(() => parseUpdateTaskInput({ lifetimeValue: 1 })).toThrow(/not valid/);
		expect(() => parseUpdateTaskInput({ id: 7, schedule: { ...schedule, hour: '25' } })).toThrow(/hour/);
	});
});

describe('update plan', () => {
	it('sends only what really changed, and keeps removal dates fixed by default', () => {
		const p = planUpdateTask(parseUpdateTaskInput({ id: 7, lifetimeValue: 4, enabled: true, recursive: false }), tasks);
		expect(p.params).toEqual([7, { lifetime_value: 4, lifetime_unit: 'WEEK', fixate_removal_date: true }]);
		expect(p.changed).toEqual(['how long to keep']);
		expect(p.retention).toBe(true);
		expect(p.target).toBe('snapshot task 7 of minivault/remora-scratch (how long to keep)');
	});
	it('sends the lifetime as a pair when only one half changes', () => {
		expect(planUpdateTask(parseUpdateTaskInput({ id: 7, lifetimeUnit: 'MONTH' }), tasks).params[1]).toMatchObject({ lifetime_value: 2, lifetime_unit: 'MONTH' });
	});
	it('does not mention the removal dates for a change that cannot affect them', () => {
		const p = planUpdateTask(parseUpdateTaskInput({ id: 7, enabled: false, allowEmpty: false }), tasks);
		expect(p.params).toEqual([7, { enabled: false, allow_empty: false }]);
		expect(p.retention).toBe(false);
		expect(p.changed).toEqual(['empty snapshots', 'on or off']);
	});
	it('can leave the removal dates to be recalculated, only if that was asked for', () => {
		expect(planUpdateTask(parseUpdateTaskInput({ id: 7, lifetimeValue: 1, fixateRemovalDate: false }), tasks).params[1]).toMatchObject({ fixate_removal_date: false });
	});
	it('changes a schedule, and clears the exclusions when the datasets below are turned off', () => {
		const p = planUpdateTask(parseUpdateTaskInput({ id: 8, recursive: false }), tasks);
		expect(p.params[1]).toMatchObject({ recursive: false, exclude: [] });
		expect(planUpdateTask(parseUpdateTaskInput({ id: 7, schedule: { ...schedule, hour: '3' } }), tasks).params[1]).toMatchObject({ schedule: { ...schedule, hour: '3' } });
	});
	it('refuses exclusions off the dataset or without the datasets below, and a clash of naming schemas', () => {
		expect(() => planUpdateTask(parseUpdateTaskInput({ id: 8, exclude: ['minivault/x'] }), tasks)).toThrow(/not below vault/);
		expect(() => planUpdateTask(parseUpdateTaskInput({ id: 7, exclude: ['minivault/remora-scratch/x'] }), tasks)).toThrow(/only apply when/);
		const two = [...tasks, task({ id: 9, naming_schema: 'other-%Y-%m-%d_%H-%M' })];
		expect(() => planUpdateTask(parseUpdateTaskInput({ id: 9, namingSchema: 'auto-%Y-%m-%d_%H-%M' }), two)).toThrow(Blocked);
	});
	it('says nothing to change, and when the task is gone', () => {
		expect(() => planUpdateTask(parseUpdateTaskInput({ id: 7, lifetimeValue: 2, lifetimeUnit: 'WEEK', enabled: true }), tasks)).toThrow(/Nothing to change/);
		expect(() => planUpdateTask(parseUpdateTaskInput({ id: 99, enabled: false }), tasks)).toThrow(/no longer there/);
	});
	it('reads a task back the way the form writes it', () => {
		expect(settingsOf(tasks[1]!)).toMatchObject({ recursive: true, exclude: ['vault/media'], lifetimeValue: 2, lifetimeUnit: 'WEEK', namingSchema: 'weekly-%Y%m%d-%H%M', enabled: true, allowEmpty: true });
		expect(settingsOf(task({ schedule: { minute: '0', hour: '0', dom: '*', month: '*', dow: 'mon,fri', begin: '00:00', end: '23:59' } })).schedule.dow).toBe('1,5');
	});
});

describe('retention answers', () => {
	it('is unchanged when TrueNAS lists no snapshots', () => {
		expect(retentionUnchanged({})).toBe(true);
		expect(retentionUnchanged({ shortened: [], extended: [] })).toBe(true);
		expect(retentionUnchanged(null)).toBe(true);
		expect(retentionUnchanged({ shortened: ['a@b'] })).toBe(false);
	});
});

describe('the allowlist', () => {
	it('allows create, update and delete on the write connection, the previews on the read one, and not run', () => {
		expect(isWriteMethod('pool.snapshottask.create')).toBe(true);
		expect(isWriteMethod('pool.snapshottask.update')).toBe(true);
		expect(isWriteMethod('pool.snapshottask.delete')).toBe(true);
		expect(isWriteMethod('pool.snapshottask.run')).toBe(false);
		expect(isReadMethod('pool.snapshottask.delete_will_change_retention_for')).toBe(true);
		expect(isWriteMethod('pool.snapshottask.delete_will_change_retention_for')).toBe(false);
		expect(isReadMethod('pool.snapshottask.delete')).toBe(false);
		expect(isReadMethod('pool.snapshottask.update_will_change_retention_for')).toBe(true);
		expect(isReadMethod('pool.snapshottask.create')).toBe(false);
		expect(isWriteMethod('pool.snapshottask.update_will_change_retention_for')).toBe(false);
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
		server.handlers.set('pool.snapshottask.create', ([d]) => ({ id: 11, ...(d as object) }));
		server.handlers.set('pool.snapshottask.update', ([i, d]) => ({ id: i, ...(d as object) }));
		server.handlers.set('pool.snapshottask.delete', () => true);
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
	it('creates and updates with exactly the planned call, and audits both', async () => {
		const c = planCreateTask(parseCreateTaskInput({ dataset: 'minivault/downloads', schedule }), tasks);
		await createTask(writer, actor, c);
		expect(server.calls.at(-1)).toEqual({ method: 'pool.snapshottask.create', params: [c.params] });
		const u = planUpdateTask(parseUpdateTaskInput({ id: 7, lifetimeValue: 9 }), tasks);
		await updateTask(writer, actor, u);
		expect(server.calls.at(-1)).toEqual({ method: 'pool.snapshottask.update', params: [7, { lifetime_value: 9, lifetime_unit: 'WEEK', fixate_removal_date: true }] });
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok', 'requested', 'ok']);
		expect(audit.at(-1)).toContain('"target":"snapshot task 7 of minivault/remora-scratch (how long to keep)"');
	});
	it('deletes with exactly the id and the removal-date flag, and audits it', async () => {
		const plan = planDeleteTask(parseDeleteTaskInput({ id: 7, confirm: 'minivault/remora-scratch' }), tasks);
		await deleteTask(writer, actor, plan);
		expect(server.calls.at(-1)).toEqual({ method: 'pool.snapshottask.delete', params: [7, { fixate_removal_date: true }] });
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok']);
		expect(audit.at(-1)).toContain('"target":"snapshot task 7 of minivault/remora-scratch"');
	});
	it('does not call TrueNAS when the audit entry cannot be written', async () => {
		setAuditSink(() => {
			throw new Error('disk full');
		});
		const before = server.calls.length;
		await expect(createTask(writer, actor, planCreateTask(parseCreateTaskInput({ dataset: 'minivault/downloads', schedule }), tasks))).rejects.toThrow();
		expect(server.calls.length).toBe(before);
	});
});

describe('shortening a lifetime and summarising what a task would stop owning', () => {
	it('recognises a shorter lifetime, in any unit', () => {
		expect(planUpdateTask(parseUpdateTaskInput({ id: 7, lifetimeValue: 1 }), tasks).shortens).toBe(true); // 2 weeks -> 1 week
		expect(planUpdateTask(parseUpdateTaskInput({ id: 7, lifetimeUnit: 'DAY' }), tasks).shortens).toBe(true); // 2 weeks -> 2 days
		expect(planUpdateTask(parseUpdateTaskInput({ id: 7, lifetimeValue: 13, lifetimeUnit: 'DAY' }), tasks).shortens).toBe(true); // 14 days -> 13
		expect(planUpdateTask(parseUpdateTaskInput({ id: 7, lifetimeValue: 14, lifetimeUnit: 'DAY' }), tasks).shortens).toBe(false); // the same length in other words
		expect(planUpdateTask(parseUpdateTaskInput({ id: 7, lifetimeValue: 3 }), tasks).shortens).toBe(false);
		expect(planUpdateTask(parseUpdateTaskInput({ id: 7, lifetimeUnit: 'MONTH' }), tasks).shortens).toBe(false);
		expect(planUpdateTask(parseUpdateTaskInput({ id: 7, enabled: false }), tasks).shortens).toBe(false);
	});
	it('reads the acceptance flags, defaulting to not accepted', () => {
		expect(parseUpdateTaskInput({ id: 7, lifetimeValue: 1 })).toMatchObject({ acceptShortening: false, acceptRetentionChange: false, fixateRemovalDate: true });
		expect(parseUpdateTaskInput({ id: 7, lifetimeValue: 1, acceptShortening: true }).acceptShortening).toBe(true);
		expect(() => parseUpdateTaskInput({ id: 7, lifetimeValue: 1, acceptShortening: 'yes' })).toThrow(InputError);
	});
	it('counts snapshots and datasets in TrueNAS’s answer (dataset → snapshot names)', () => {
		const answer = { vault: ['vault@a', 'vault@b'], 'vault/x': ['vault/x@a'], 'vault/empty': [] };
		expect(summarizeRetention(answer)).toEqual({ snapshots: 3, datasets: 2, names: ['vault@a', 'vault@b', 'vault/x@a'] });
		expect(summarizeRetention(answer, 1).names).toEqual(['vault@a']);
		expect(summarizeRetention({})).toEqual({ snapshots: 0, datasets: 0, names: [] });
		expect(summarizeRetention(null)).toEqual({ snapshots: 0, datasets: 0, names: [] });
	});
	it('converts lifetimes for comparison', () => {
		expect(lifetimeHours(2, 'WEEK')).toBe(336);
		expect(lifetimeHours(1, 'YEAR')).toBeGreaterThan(lifetimeHours(12, 'MONTH'));
	});
});

describe('delete plan', () => {
	it('needs the dataset of the task typed again, and refuses anything else', () => {
		expect(() => planDeleteTask(parseDeleteTaskInput({ id: 7 }), tasks)).toThrow(Blocked);
		expect(() => planDeleteTask(parseDeleteTaskInput({ id: 7, confirm: 'minivault' }), tasks)).toThrow("Type the task's dataset, minivault/remora-scratch, to confirm.");
		expect(planDeleteTask(parseDeleteTaskInput({ id: 7, confirm: ' minivault/remora-scratch ' }), tasks).params).toEqual([7, { fixate_removal_date: true }]);
	});
	it('lets the snapshots keep their removal dates unless told otherwise', () => {
		expect(planDeleteTask(parseDeleteTaskInput({ id: 8, confirm: 'vault', fixateRemovalDate: false }), tasks).params).toEqual([8, { fixate_removal_date: false }]);
	});
	it('refuses a task that is gone, a system dataset and unknown fields', () => {
		expect(() => planDeleteTask(parseDeleteTaskInput({ id: 99, confirm: 'x' }), tasks)).toThrow(/no longer there/);
		expect(() => planDeleteTask(parseDeleteTaskInput({ id: 3, confirm: 'boot-pool/.system' }), [task({ id: 3, dataset: 'boot-pool/.system' })])).toThrow(/system datasets/);
		expect(() => parseDeleteTaskInput({ id: 7, confirm: 'a', force: true })).toThrow(InputError);
		expect(() => parseDeleteTaskInput({ id: 'x' })).toThrow(InputError);
	});
});
