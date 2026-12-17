import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { InputError } from './shares.ts';
import { parseUpgradeInput, toUpgradeTarget, upgradeBlocked, upgradePool, type UpgradeInput, type UpgradeTarget } from './pool-upgrade.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { poolUpgradeQuery } from './queries.ts';
import { Writer } from './writer.ts';

const target = (o: Partial<UpgradeTarget> = {}): UpgradeTarget => ({ id: 4, name: 'vault', status: 'ONLINE', upgraded: false, ...o });
const input = (o: Partial<UpgradeInput> = {}): UpgradeInput => ({ pool: 'vault', confirm: 'vault', acceptOneWay: true, ...o });

describe('upgrade input', () => {
	it('takes the pool, the typed name and the tick, nothing else', () => {
		expect(parseUpgradeInput({ pool: ' vault ', confirm: 'vault', acceptOneWay: true })).toEqual({ pool: 'vault', confirm: 'vault', acceptOneWay: true });
		expect(parseUpgradeInput({ pool: 'vault' })).toEqual({ pool: 'vault', confirm: '', acceptOneWay: false });
	});

	it('refuses extra keys, odd names and wrong types', () => {
		expect(() => parseUpgradeInput({ pool: 'vault', force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseUpgradeInput({ pool: '../x' })).toThrow(/Pick a pool/);
		expect(() => parseUpgradeInput({ pool: 'vault', confirm: 3 })).toThrow(InputError);
		expect(() => parseUpgradeInput({ pool: 'vault', acceptOneWay: 'yes' })).toThrow(InputError);
		expect(() => parseUpgradeInput(null)).toThrow(InputError);
		expect(() => parseUpgradeInput([])).toThrow(InputError);
	});
});

describe('toUpgradeTarget', () => {
	it('reads id, state and the upgrade flag', () => {
		expect(toUpgradeTarget([{ id: 4, name: 'vault', status: 'ONLINE', is_upgraded: false }], 'vault')).toEqual(target());
		expect(toUpgradeTarget([{ id: 4, name: 'vault', status: 'ONLINE', is_upgraded: true }], 'vault')?.upgraded).toBe(true);
	});

	it('keeps "TrueNAS did not say" apart from "false"', () => {
		expect(toUpgradeTarget([{ id: 4, name: 'vault', status: 'ONLINE' }], 'vault')?.upgraded).toBeNull();
	});

	it('is null for a missing pool, a missing id and junk', () => {
		expect(toUpgradeTarget([{ id: 1, name: 'other' }], 'vault')).toBeNull();
		expect(toUpgradeTarget([{ name: 'vault' }], 'vault')).toBeNull();
		expect(toUpgradeTarget([{ id: '4', name: 'vault' }], 'vault')).toBeNull();
		expect(toUpgradeTarget(null, 'vault')).toBeNull();
	});
});

describe('upgradeBlocked', () => {
	it('allows an online or degraded pool with newer features, the name typed and the tick set', () => {
		expect(upgradeBlocked(input(), target())).toBeNull();
		expect(upgradeBlocked(input({ confirm: ' vault ' }), target({ status: 'DEGRADED' }))).toBeNull();
	});

	it('refuses a pool that is gone, already upgraded or of unknown state', () => {
		expect(upgradeBlocked(input(), null)).toMatch(/no such pool/);
		expect(upgradeBlocked(input(), target({ upgraded: true }))).toMatch(/nothing to upgrade/);
		expect(upgradeBlocked(input(), target({ upgraded: null }))).toMatch(/did not say/);
		expect(upgradeBlocked(input(), target({ status: 'OFFLINE' }))).toMatch(/OFFLINE/);
	});

	it('needs the typed name and the one-way tick', () => {
		expect(upgradeBlocked(input({ confirm: '' }), target())).toMatch(/Type the pool's name/);
		expect(upgradeBlocked(input({ confirm: 'Vault' }), target())).toMatch(/Type the pool's name/);
		expect(upgradeBlocked(input({ acceptOneWay: false }), target())).toMatch(/can not be undone/);
	});
});

describe('the query and the allowlist', () => {
	it('asks for one pool and four fields', () => {
		expect(poolUpgradeQuery('vault')).toEqual([[['name', '=', 'vault']], { select: ['id', 'name', 'status', 'is_upgraded'], extra: { is_upgraded: true } }]);
	});

	it('lists pool.upgrade for writes only, and keeps export, destroy and the rest of the pool methods out of reach', () => {
		expect(isWriteMethod('pool.upgrade')).toBe(true);
		expect(isReadMethod('pool.upgrade')).toBe(false);
		for (const m of ['pool.export', 'pool.expand', 'pool.import_pool', 'pool.dataset.change_key', 'pool.is_upgraded']) expect(isWriteMethod(m), m).toBe(false);
	});
});

describe('upgrade against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('pool.upgrade', () => true);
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

	it('sends exactly the pool id and audits the request and the outcome', async () => {
		await upgradePool(writer, actor, target());
		expect(server.calls.at(-1)).toEqual({ method: 'pool.upgrade', params: [4] });
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok']);
		expect(audit.at(-1)).toContain('"target":"upgrade the ZFS features of pool vault"');
	});
});
