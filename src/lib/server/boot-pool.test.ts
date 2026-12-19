import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { bootScrubBlocked, parseBootScrubInput, startBootScrub } from './boot-scrub.ts';
import { conditionsOf, type ConditionInput } from './notifier.ts';
import { bootStateQuery } from './queries.ts';
import { isReadMethod, isWriteMethod, WRITE_METHODS } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import { toBootPool, toDisks } from './zfs.ts';
import { DEFAULT_CONFIG, type NotifyConfig } from '../notify.ts';

// The shape file03 answers for boot.get_state (27.0.0), shortened.
const state = (over: Record<string, unknown> = {}) => ({
	name: 'boot-pool',
	path: '/',
	status: 'ONLINE',
	status_code: 'OK',
	status_detail: null,
	healthy: true,
	warning: false,
	is_upgraded: false,
	size: 158913789952,
	allocated: 18607767552,
	free: 140306022400,
	freeing: 0,
	fragmentation: '16',
	autotrim: { parsed: 'off', value: 'off' },
	dedup_table_size: 0,
	dedup_table_quota: 'auto',
	expand: null,
	scan: { function: 'SCRUB', state: 'FINISHED', start_time: { $date: 1797216302000 }, end_time: { $date: 1797216377000 }, percentage: 99.99, bytes_processed: 18458046464, bytes_to_process: 18457198592, errors: 0, total_secs_left: null },
	topology: { data: [{ name: '/dev/sdh3', type: 'DISK', status: 'ONLINE', guid: '1', disk: 'sdh', device: 'sdh3', stats: { read_errors: 0, write_errors: 0, checksum_errors: 0, size: 100, allocated: 10, fragmentation: 3, configured_ashift: 12, bytes: [0, 5, 6] }, children: [] }], log: [], cache: [], spare: [], special: [], dedup: [] },
	...over
});
const disks = toDisks([{ name: 'sdh', model: 'INTEL SSDSA2M160G2GC', type: 'SSD', size: 160041885696, rotationrate: null, bus: 'ATA' }], { sdh: 31 });

describe('the boot pool, shaped for the page', () => {
	it('reads health, space, the last scan and the disk with its model and temperature', () => {
		const p = toBootPool(state(), disks)!;
		expect(p).toMatchObject({ name: 'boot-pool', status: 'ONLINE', healthy: true, size: 158913789952, allocated: 18607767552, fragmentation: 16, scan: { kind: 'SCRUB', state: 'FINISHED', errors: 0 } });
		const leaf = p.groups[0]!.vdevs[0]!;
		expect(leaf.disk).toMatchObject({ name: 'sdh', model: 'INTEL SSDSA2M160G2GC', type: 'SSD', temperature: 31 });
	});
	it('says a single boot disk has no redundancy, as a note and not a warning, and leaves out the data-pool notes', () => {
		const notes = toBootPool(state(), disks)!.notes;
		expect(notes.map((n) => [n.tone, n.text])).toEqual([['info', '/dev/sdh3 has no redundancy: one failed disk loses the pool.']]);
		// no "no scrub is scheduled" and no "newer ZFS feature flags" for the boot pool
		expect(notes.map((n) => n.text).join(' ')).not.toMatch(/scrub is scheduled|feature flags/);
	});
	it('a degraded pool, disk errors and a scan that found errors are problems', () => {
		const bad = state({
			status: 'DEGRADED',
			healthy: false,
			scan: { function: 'SCRUB', state: 'FINISHED', end_time: { $date: 1 }, errors: 2 },
			topology: { data: [{ name: 'm', type: 'MIRROR', status: 'DEGRADED', guid: '1', stats: {}, children: [{ name: 'a', type: 'DISK', status: 'FAULTED', guid: '2', disk: 'sdh', stats: { read_errors: 4, write_errors: 0, checksum_errors: 1 }, children: [] }, { name: 'b', type: 'DISK', status: 'ONLINE', guid: '3', stats: {}, children: [] }] }] }
		});
		const t = toBootPool(bad, disks)!.notes.map((n) => `${n.tone}: ${n.text}`).join('\n');
		expect(t).toMatch(/bad: The pool is DEGRADED/);
		expect(t).toMatch(/warn: sdh: 4 read, 0 write and 1 checksum errors/);
		expect(t).toMatch(/bad: sdh is FAULTED/);
		expect(t).toMatch(/bad: The last scrub found 2 errors/);
		expect(t).not.toMatch(/no redundancy/);
	});
	it('is null for an answer that is not a pool, and shows no secret-looking field', () => {
		expect(toBootPool(null, disks)).toBeNull();
		expect(toBootPool([], disks)).toBeNull();
		expect(JSON.stringify(toBootPool(state({ encryption_key: 'k', serial: 'SN1' }), disks))).not.toMatch(/encryption_key|SN1/);
	});
	it('asks for nothing but the state', () => {
		expect(bootStateQuery()).toEqual([]);
	});
});

describe('starting a scrub of the boot pool', () => {
	const pool = (status: string, scan: { kind: string; state: string } | null = null) => ({ name: 'boot-pool', status, scan: scan ? { ...scan, percentage: null, startedAt: null, endedAt: null, errors: 0, bytesProcessed: null, bytesToProcess: null, secondsLeft: null } : null });
	it('only on an online or degraded pool with no scan running', () => {
		expect(bootScrubBlocked(pool('ONLINE'))).toBeNull();
		expect(bootScrubBlocked(pool('DEGRADED', { kind: 'SCRUB', state: 'FINISHED' }))).toBeNull();
		expect(bootScrubBlocked(pool('ONLINE', { kind: 'SCRUB', state: 'SCANNING' }))).toMatch(/scrub is already running/);
		expect(bootScrubBlocked(pool('ONLINE', { kind: 'RESILVER', state: 'SCANNING' }))).toMatch(/resilver is already running/);
		expect(bootScrubBlocked(pool('FAULTED'))).toMatch(/FAULTED: a scrub can't run/);
		expect(bootScrubBlocked(null)).toMatch(/could not be read/);
	});
	it('takes an empty body and nothing else', () => {
		expect(parseBootScrubInput({})).toEqual({});
		expect(parseBootScrubInput(undefined)).toEqual({});
		expect(() => parseBootScrubInput({ pool: 'tank' })).toThrow(/Not accepted here: pool/);
		expect(() => parseBootScrubInput({ action: 'STOP' })).toThrow(/Not accepted/);
	});
});

describe('against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];
	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('boot.scrub', () => 77);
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
	it('sends boot.scrub with no parameters and audits it', async () => {
		await startBootScrub(writer, { id: 'oid-1', name: 'Kim' });
		expect(server.calls.filter((c) => c.method.startsWith('boot.')).map((c) => [c.method, c.params])).toEqual([['boot.scrub', []]]);
		const targets = audit.map((l) => JSON.parse(l.slice(8)).target as string).filter(Boolean);
		expect(targets[0]).toBe('start a scrub of the boot pool');
		expect(JSON.parse(audit[0]!.slice(8)).outcome).toBe('requested');
	});
});

describe('the allowlist', () => {
	it('boot.get_state is a read; boot.scrub is a write job; nothing that stops one or changes the boot disks is listed', () => {
		expect(isReadMethod('boot.get_state')).toBe(true);
		expect(isWriteMethod('boot.get_state')).toBe(false);
		expect(isWriteMethod('boot.scrub')).toBe(true);
		expect(isReadMethod('boot.scrub')).toBe(false);
		expect(WRITE_METHODS.get('boot.scrub')?.job).toBe(true);
		for (const m of ['boot.attach', 'boot.detach', 'boot.replace', 'boot.set_scrub_interval', 'boot.update_initramfs']) expect([isReadMethod(m), isWriteMethod(m)], m).toEqual([false, false]);
	});
});

describe('the alert for an unhealthy boot pool', () => {
	const on: NotifyConfig = { ...DEFAULT_CONFIG, enabled: true, host: 'mail.doman.dk', from: 'remora@doman.dk', to: ['kim@doman.dk'] };
	const none: ConditionInput = { pools: [], alerts: [], services: [] };
	it('is reported under Pool health, red when not online and amber when online but not healthy', () => {
		const c1 = conditionsOf(on, { ...none, bootPool: { name: 'boot-pool', status: 'DEGRADED', healthy: false } });
		expect(c1.map((x) => [x.key, x.level, x.kind])).toEqual([['health:boot-pool', 'warn', 'health']]);
		const c2 = conditionsOf(on, { ...none, bootPool: { name: 'boot-pool', status: 'FAULTED', healthy: false } });
		expect(c2[0]).toMatchObject({ key: 'health:boot-pool', level: 'bad' });
		expect(c2[0]!.text).toMatch(/Boot environments page/);
		const c3 = conditionsOf(on, { ...none, bootPool: { name: 'boot-pool', status: 'ONLINE', healthy: false } });
		expect(c3[0]).toMatchObject({ key: 'health:boot-pool', level: 'warn' });
	});
	it('says nothing for a healthy boot pool, an unknown one, or when Pool health is switched off', () => {
		expect(conditionsOf(on, { ...none, bootPool: { name: 'boot-pool', status: 'ONLINE', healthy: true } })).toEqual([]);
		expect(conditionsOf(on, { ...none, bootPool: null })).toEqual([]);
		expect(conditionsOf({ ...on, events: { ...on.events, health: false } }, { ...none, bootPool: { name: 'boot-pool', status: 'FAULTED', healthy: false } })).toEqual([]);
	});
});

describe('Hub: the boot pool and the disk facts', () => {
	// eslint-disable-next-line @typescript-eslint/consistent-type-imports
	const make = async (withBoot: boolean) => {
		const { Hub } = await import('./hub.ts');
		const { FixtureClient } = await import('./truenas/fixtures.ts');
		const { zfsPoolsQuery, scrubTasksQuery, disksQuery } = await import('./queries.ts');
		const pool = { name: 'tank', status: 'ONLINE', healthy: true, topology: { data: [{ name: 'a', type: 'DISK', status: 'ONLINE', guid: '9', disk: 'sda', stats: {}, children: [] }] } };
		const client = new FixtureClient({
			meta: { apiVersion: 'v27.0.0', recordedAt: '2026-12-19T00:00:00Z', boxVersion: '27.0.0' },
			calls: [
				{ method: 'system.info', params: [], result: { version: '27.0.0', hostname: 'file03' } },
				{ method: 'pool.query', params: [], result: [] },
				{ method: 'alert.list', params: [], result: [] },
				{ method: 'core.get_jobs', params: [], result: [] },
				{ method: 'sharing.smb.query', params: [], result: [] },
				{ method: 'sharing.nfs.query', params: [], result: [] },
				{ method: 'app.query', params: [], result: [] },
				{ method: 'app.upgrade_summary', params: [], result: {} },
				{ method: 'pool.query', params: zfsPoolsQuery(), result: [pool] },
				{ method: 'pool.scrub.query', params: scrubTasksQuery(), result: [] },
				{ method: 'disk.query', params: disksQuery(), result: [{ name: 'sda', type: 'HDD' }, { name: 'sdh', model: 'INTEL SSD', type: 'SSD', size: 1 }] },
				{ method: 'disk.temperatures', params: [], result: { sda: 30, sdh: 33 } },
				{ method: 'pool.dataset.query', params: [[['id', '=', 'tank']], { extra: { retrieve_children: false, flat: true }, limit: 1 }], result: [] },
				...(withBoot ? [{ method: 'boot.get_state', params: [], result: state() }] : [])
			],
			datasets: [],
			events: []
		});
		return new Hub({ client, mode: 'fixtures', host: 'fixtures' });
	};

	it('includes the boot pool\'s disk, with its temperature, next to the data pools\' disks', async () => {
		const hub = await make(true);
		const facts = await hub.diskFacts(0);
		expect(facts?.map((f) => `${f.pool}/${f.name}`).sort()).toEqual(['boot-pool/sdh', 'tank/sda']);
		expect(facts?.find((f) => f.pool === 'boot-pool')).toMatchObject({ model: 'INTEL SSD', temperature: 33 });
		hub.stop();
	});
	it('an unreadable boot pool makes the disk facts unknown, never "fine"', async () => {
		const hub = await make(false);
		expect(await hub.bootPool()).toBeNull();
		expect(await hub.diskFacts(0)).toBeNull();
		hub.stop();
	});
	it('the page read says which part failed', async () => {
		const hub = await make(false);
		const r = await hub.boot();
		expect(r.pool).toBeNull();
		expect(r.problems.join(' ')).toMatch(/boot pool could not be read/);
		hub.stop();
	});
});

describe('Hub: host findings', () => {
	const make = async (withBoot: boolean, smbSmb1: boolean | null) => {
		const { Hub } = await import('./hub.ts');
		const { FixtureClient } = await import('./truenas/fixtures.ts');
		const { bootEnvironmentsQuery, smbConfigQuery } = await import('./queries.ts');
		const client = new FixtureClient({
			meta: { apiVersion: 'v27.0.0', recordedAt: '2026-12-19T00:00:00Z', boxVersion: '27.0.0' },
			calls: [
				{ method: 'system.info', params: [], result: { version: '27.0.0', hostname: 'file03' } },
				{ method: 'pool.query', params: [], result: [] },
				{ method: 'alert.list', params: [], result: [] },
				{ method: 'core.get_jobs', params: [], result: [] },
				{ method: 'sharing.smb.query', params: [], result: [] },
				{ method: 'sharing.nfs.query', params: [], result: [] },
				{ method: 'app.query', params: [], result: [] },
				{ method: 'app.upgrade_summary', params: [], result: {} },
				{ method: 'disk.query', params: [], result: [] },
				{ method: 'disk.temperatures', params: [], result: {} },
				{ method: 'boot.environment.query', params: bootEnvironmentsQuery(), result: [{ id: '27.0.0', dataset: 'boot-pool/ROOT/27.0.0', active: true, activated: true, created: { $date: 1 }, used_bytes: 1, keep: false, can_activate: true }] },
				...(smbSmb1 === null ? [] : [{ method: 'smb.config', params: smbConfigQuery(), result: { netbiosname: 'F', workgroup: 'W', minimum_protocol: smbSmb1 ? 'SMB1' : 'SMB2', encryption: 'DEFAULT', ntlmv1_auth: false } }]),
				...(withBoot ? [{ method: 'boot.get_state', params: [], result: state() }] : [])
			],
			datasets: [],
			events: []
		});
		return new Hub({ client, mode: 'fixtures', host: 'fixtures' });
	};
	it('collects the findings of all three parts', async () => {
		const hub = await make(true, true);
		const r = await hub.hostFindings(0);
		expect(r.unread).toEqual([]);
		expect(r.findings.map((f) => f.key).sort()).toEqual(['boot:single', 'smb:smb1']);
		hub.stop();
	});
	it('names a part that could not be read and concludes nothing from it', async () => {
		const hub = await make(false, null);
		const r = await hub.hostFindings(0);
		expect(r.unread).toEqual(['Boot pool: could not be read', 'SMB settings: could not be read']);
		expect(r.findings.map((f) => f.key)).toEqual(['boot:single']);
		hub.stop();
	});
});
