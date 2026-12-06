import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { InputError } from './shares.ts';
import { parseScrubInput, scrubBlocked, scrubPool, toScrubTarget, type ScrubTarget } from './scrub-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const target = (o: Partial<ScrubTarget> = {}): ScrubTarget => ({ name: 'minivault', status: 'ONLINE', scanKind: 'SCRUB', scanState: 'FINISHED', ...o });

describe('scrub input', () => {
	it('takes a pool name and START or STOP, nothing else', () => {
		expect(parseScrubInput({ pool: 'minivault', action: 'START' })).toEqual({ pool: 'minivault', action: 'START' });
		expect(parseScrubInput({ pool: ' vault ', action: 'STOP' })).toEqual({ pool: 'vault', action: 'STOP' });
	});

	it('never accepts PAUSE, other actions, extra keys or odd names', () => {
		expect(() => parseScrubInput({ pool: 'vault', action: 'PAUSE' })).toThrow(InputError);
		expect(() => parseScrubInput({ pool: 'vault', action: 'start' })).toThrow(/START or STOP/);
		expect(() => parseScrubInput({ pool: 'vault', action: 'START', threshold: 0 })).toThrow(/Not accepted here: threshold/);
		expect(() => parseScrubInput({ pool: '', action: 'START' })).toThrow(/Pick a pool/);
		expect(() => parseScrubInput({ pool: '../etc', action: 'START' })).toThrow(/Pick a pool/);
		expect(() => parseScrubInput({ pool: 'a b', action: 'START' })).toThrow(/Pick a pool/);
		expect(() => parseScrubInput(null)).toThrow(InputError);
		expect(() => parseScrubInput([])).toThrow(InputError);
	});
});

describe('toScrubTarget', () => {
	it('reads state and scan from a fresh pool answer', () => {
		expect(toScrubTarget([{ name: 'vault', status: 'ONLINE', scan: { function: 'SCRUB', state: 'SCANNING' } }], 'vault')).toEqual({ name: 'vault', status: 'ONLINE', scanKind: 'SCRUB', scanState: 'SCANNING' });
		expect(toScrubTarget([{ name: 'vault', status: 'DEGRADED', scan: null }], 'vault')).toEqual({ name: 'vault', status: 'DEGRADED', scanKind: null, scanState: null });
	});

	it('is null for a pool that is not in the answer, and copes with junk', () => {
		expect(toScrubTarget([{ name: 'other' }], 'vault')).toBeNull();
		expect(toScrubTarget(null, 'vault')).toBeNull();
		expect(toScrubTarget([null, 3, { name: 'vault' }], 'vault')).toEqual({ name: 'vault', status: 'UNKNOWN', scanKind: null, scanState: null });
	});
});

describe('scrubBlocked', () => {
	it('allows a start on an online or degraded pool that is not being scanned', () => {
		expect(scrubBlocked('START', target())).toBeNull();
		expect(scrubBlocked('START', target({ status: 'DEGRADED', scanKind: null, scanState: null }))).toBeNull();
		expect(scrubBlocked('START', target({ scanKind: 'RESILVER', scanState: 'FINISHED' }))).toBeNull();
	});

	it('refuses a start on a pool that is not usable, or already being scanned', () => {
		expect(scrubBlocked('START', null)).toMatch(/no such pool/);
		expect(scrubBlocked('START', target({ status: 'OFFLINE' }))).toMatch(/OFFLINE/);
		expect(scrubBlocked('START', target({ status: 'UNAVAIL' }))).toMatch(/UNAVAIL/);
		expect(scrubBlocked('START', target({ scanState: 'SCANNING' }))).toMatch(/scrub is already running/);
		expect(scrubBlocked('START', target({ scanKind: 'RESILVER', scanState: 'SCANNING' }))).toMatch(/resilver is already running/);
	});

	it('stops only a running scrub, never a resilver', () => {
		expect(scrubBlocked('STOP', target({ scanState: 'SCANNING' }))).toBeNull();
		expect(scrubBlocked('STOP', target())).toMatch(/No scrub is running/);
		expect(scrubBlocked('STOP', target({ scanKind: 'RESILVER', scanState: 'SCANNING' }))).toMatch(/resilver/);
		expect(scrubBlocked('STOP', null)).toMatch(/no such pool/);
	});
});

describe('the allowlist', () => {
	it('lists the scrub method for writes only, and no other pool method', () => {
		expect(isWriteMethod('pool.scrub.scrub')).toBe(true);
		expect(isReadMethod('pool.scrub.scrub')).toBe(false);
		for (const m of ['pool.scrub', 'pool.scrub.run', 'pool.scrub.create', 'pool.scrub.update', 'pool.scrub.delete', 'pool.export', 'pool.create', 'pool.update', 'pool.replace', 'pool.remove', 'pool.detach', 'pool.attach', 'pool.offline', 'pool.expand', 'boot.scrub']) {
			expect(isWriteMethod(m), m).toBe(false);
		}
	});
});

describe('scrub writes against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('pool.scrub.scrub', () => 4711);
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

	it('sends exactly the pool name and the action, and audits the job as started', async () => {
		const run = await scrubPool(writer, actor, { pool: 'minivault', action: 'START' });
		expect(server.calls.at(-1)).toEqual({ method: 'pool.scrub.scrub', params: ['minivault', 'START'] });
		expect(run.jobId).toBe(4711);
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'started']);
		expect(audit.at(-1)).toContain('"target":"start scrub of minivault"');
	});

	it('stops with the same two parameters', async () => {
		await scrubPool(writer, actor, { pool: 'vault', action: 'STOP' });
		expect(server.calls.at(-1)).toEqual({ method: 'pool.scrub.scrub', params: ['vault', 'STOP'] });
		expect(audit.at(-1)).toContain('"target":"stop scrub of vault"');
	});
});
