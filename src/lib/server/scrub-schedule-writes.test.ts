import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { InputError } from './shares.ts';
import { parseScrubScheduleInput, planScrubSchedule, saveScrubSchedule, toScrubScheduleState, type ScrubScheduleState } from './scrub-schedule-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Blocked } from './user-writes.ts';
import { Writer } from './writer.ts';

const SUNDAY = { minute: '0', hour: '0', dom: '*', month: '*', dow: '7' };
const state = (schedules: ScrubScheduleState['schedules'] = []): ScrubScheduleState => ({ poolId: 2, poolName: 'minivault', schedules });
const existing = { id: 5, threshold: 35, description: '', schedule: SUNDAY, enabled: true };

describe('parseScrubScheduleInput', () => {
	it('takes the pool and only the fields it knows, checked', () => {
		expect(parseScrubScheduleInput({ pool: ' minivault ', threshold: 28, description: ' Sundays ', schedule: { minute: '30', hour: '2', dom: '*', month: '*', dow: 'sun' }, enabled: false })).toEqual({
			pool: 'minivault',
			threshold: 28,
			description: 'Sundays',
			schedule: { minute: '30', hour: '2', dom: '*', month: '*', dow: '7' },
			enabled: false
		});
		expect(parseScrubScheduleInput({ pool: 'vault' })).toEqual({ pool: 'vault' });
	});

	it('refuses what is not valid', () => {
		const bad = (body: unknown) => () => parseScrubScheduleInput(body);
		expect(bad(null)).toThrow(InputError);
		expect(bad({})).toThrow(/Pick a pool/);
		expect(bad({ pool: 'a b' })).toThrow(/Pick a pool/);
		expect(bad({ pool: 'vault', extra: 1 })).toThrow(/Not accepted here: extra/);
		expect(bad({ pool: 'vault', threshold: 0 })).toThrow(/1 to 365/);
		expect(bad({ pool: 'vault', threshold: 366 })).toThrow(/1 to 365/);
		expect(bad({ pool: 'vault', threshold: 3.5 })).toThrow(/whole number/);
		expect(bad({ pool: 'vault', threshold: '35' })).toThrow(/whole number/);
		expect(bad({ pool: 'vault', description: 'x'.repeat(201) })).toThrow(/description/);
		expect(bad({ pool: 'vault', description: 'two\nlines' })).toThrow(/description/);
		expect(bad({ pool: 'vault', schedule: { minute: '61', hour: '0', dom: '*', month: '*', dow: '*' } })).toThrow(/minute/);
		expect(bad({ pool: 'vault', schedule: { minute: '0', hour: '0', dom: '*', month: '*', dow: '*', begin: '01:00' } })).toThrow(/Not accepted here: begin/);
		expect(bad({ pool: 'vault', schedule: { minute: 0, hour: '0', dom: '*', month: '*', dow: '*' } })).toThrow(/must be text/);
		expect(bad({ pool: 'vault', enabled: 'yes' })).toThrow(/true or false/);
	});
});

describe('toScrubScheduleState', () => {
	const pools = [{ id: 1, name: 'vault', status: 'ONLINE' }, { id: 2, name: 'minivault', status: 'ONLINE' }];
	it('finds the pool and the schedules that belong to it, by pool id or name', () => {
		const scrubs = [
			{ id: 4, pool: 1, pool_name: 'vault', threshold: 35, description: '', schedule: SUNDAY, enabled: true },
			{ id: 5, pool: 2, pool_name: 'minivault', threshold: 14, description: 'mini', schedule: { ...SUNDAY, dow: 'sun' }, enabled: false }
		];
		expect(toScrubScheduleState(pools, scrubs, 'minivault')).toEqual({ poolId: 2, poolName: 'minivault', schedules: [{ id: 5, threshold: 14, description: 'mini', schedule: SUNDAY, enabled: false }] });
		expect(toScrubScheduleState(pools, [], 'vault')).toEqual({ poolId: 1, poolName: 'vault', schedules: [] });
	});
	it('says null for a pool TrueNAS does not list', () => {
		expect(toScrubScheduleState(pools, [], 'gone')).toBeNull();
		expect(toScrubScheduleState(undefined, undefined, 'vault')).toBeNull();
	});
});

describe('planScrubSchedule', () => {
	it('creates a schedule for a pool that has none, with TrueNAS-like defaults for what is left out', () => {
		const plan = planScrubSchedule({ pool: 'minivault', schedule: SUNDAY }, state());
		expect(plan.method).toBe('pool.scrub.create');
		expect(plan.params).toEqual([{ pool: 2, threshold: 35, description: '', schedule: SUNDAY, enabled: true }]);
		expect(plan.target).toBe('scrub schedule for minivault');
	});

	it('needs a schedule to create one, and refuses an unknown pool', () => {
		expect(() => planScrubSchedule({ pool: 'minivault', threshold: 10 }, state())).toThrow(/when to scrub/);
		expect(() => planScrubSchedule({ pool: 'x', schedule: SUNDAY }, null)).toThrow(Blocked);
	});

	it('changes only what differs, by the schedule id, and names the fields in the audit target', () => {
		const plan = planScrubSchedule({ pool: 'minivault', threshold: 14, schedule: SUNDAY, enabled: false }, state([existing]));
		expect(plan.method).toBe('pool.scrub.update');
		expect(plan.params).toEqual([5, { threshold: 14, enabled: false }]);
		expect(plan.target).toBe('scrub schedule of minivault (days between scrubs, on or off)');
	});

	it('does not count a leading zero from TrueNAS ("00") against the same number from a form as a change', () => {
		const fromTrueNAS = toScrubScheduleState([{ id: 2, name: 'minivault' }], [{ id: 5, pool: 2, threshold: 35, description: '', schedule: { minute: '00', hour: '00', dom: '*', month: '*', dow: '7' }, enabled: true }], 'minivault')!;
		expect(() => planScrubSchedule({ pool: 'minivault', schedule: parseScrubScheduleInput({ pool: 'minivault', schedule: SUNDAY }).schedule }, fromTrueNAS)).toThrow(/Nothing to change/);
		expect(parseScrubScheduleInput({ pool: 'minivault', schedule: { minute: '05', hour: '03', dom: '*', month: '*', dow: '1-5' } }).schedule).toEqual({ minute: '5', hour: '3', dom: '*', month: '*', dow: '1-5' });
	});

	it('refuses an edit that changes nothing', () => {
		expect(() => planScrubSchedule({ pool: 'minivault', threshold: 35, schedule: SUNDAY, enabled: true, description: '' }, state([existing]))).toThrow(/Nothing to change/);
	});

	it('never adds a second schedule to a pool, and leaves a pool with two to TrueNAS', () => {
		expect(planScrubSchedule({ pool: 'minivault', schedule: { ...SUNDAY, dow: '6' } }, state([existing])).method).toBe('pool.scrub.update');
		expect(() => planScrubSchedule({ pool: 'minivault', enabled: false }, state([existing, { ...existing, id: 6 }]))).toThrow(/2 scrub schedules/);
	});
});

describe('the allowlist', () => {
	it('lists create and update as writes, not delete or run', () => {
		for (const m of ['pool.scrub.create', 'pool.scrub.update']) {
			expect(isWriteMethod(m), m).toBe(true);
			expect(isReadMethod(m), m).toBe(false);
		}
		for (const m of ['pool.scrub.delete', 'pool.scrub.run']) expect(isWriteMethod(m), m).toBe(false);
	});
});

describe('scrub schedule writes against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('pool.scrub.create', (p) => ({ id: 9, ...(p[0] as object) }));
		server.handlers.set('pool.scrub.update', () => ({ id: 5 }));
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

	it('sends exactly the new schedule to create, and audits field names only', async () => {
		await saveScrubSchedule(writer, actor, planScrubSchedule({ pool: 'minivault', schedule: SUNDAY, description: 'private note' }, state()));
		expect(server.calls.at(-1)).toEqual({ method: 'pool.scrub.create', params: [{ pool: 2, threshold: 35, description: 'private note', schedule: SUNDAY, enabled: true }] });
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok']);
		expect(audit.join('\n')).not.toContain('private note');
		expect(audit.at(-1)).toContain('"target":"scrub schedule for minivault"');
	});

	it('sends only the changed fields to update', async () => {
		await saveScrubSchedule(writer, actor, planScrubSchedule({ pool: 'minivault', enabled: false }, state([existing])));
		expect(server.calls.at(-1)).toEqual({ method: 'pool.scrub.update', params: [5, { enabled: false }] });
		expect(audit.at(-1)).toContain('"target":"scrub schedule of minivault (on or off)"');
	});
});
