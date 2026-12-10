import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { checkInput, createPool, parsePoolCreateInput, poolCreateParams, poolNames, toFreeDisks, type PoolCreateInput } from './pool-create.ts';
import { InputError } from './shares.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const TB = 1000 ** 4;
const raw = (name: string, extra: Record<string, unknown> = {}) => ({
	name,
	size: 14 * TB,
	model: 'TEST',
	type: 'HDD',
	rotationrate: 7200,
	serial: 'SECRET-SERIAL-' + name,
	lunid: 'LUN-' + name,
	identifier: '{serial}' + name,
	exported_zpool: null,
	imported_zpool: null,
	...extra
});
const input = (o: Partial<PoolCreateInput> = {}): PoolCreateInput => ({ name: 'tank', type: 'MIRROR', groups: [['sda', 'sdb']], confirm: 'tank', acceptNoRedundancy: false, ...o });

describe('parsePoolCreateInput', () => {
	it('takes a name, layout, groups of disks, the typed name and the stripe tick', () => {
		expect(parsePoolCreateInput({ name: ' tank ', type: 'RAIDZ2', groups: [['sda', 'sdb', 'sdc', 'sdd']], confirm: 'tank ' })).toEqual({
			name: 'tank',
			type: 'RAIDZ2',
			groups: [['sda', 'sdb', 'sdc', 'sdd']],
			confirm: 'tank',
			acceptNoRedundancy: false
		});
	});
	it('refuses anything else: extra keys (encryption, other groups), dRAID, bad names, bad disk names, empty groups', () => {
		const ok = { name: 'tank', type: 'MIRROR', groups: [['sda', 'sdb']] };
		expect(() => parsePoolCreateInput({ ...ok, encryption: true })).toThrow(/Not accepted here: encryption/);
		expect(() => parsePoolCreateInput({ ...ok, topology: {} })).toThrow(/Not accepted here: topology/);
		expect(() => parsePoolCreateInput({ ...ok, allow_duplicate_serials: true })).toThrow(/Not accepted here/);
		expect(() => parsePoolCreateInput({ ...ok, type: 'DRAID1' })).toThrow(/Pick a layout/);
		expect(() => parsePoolCreateInput({ ...ok, type: 'mirror' })).toThrow(/Pick a layout/);
		expect(() => parsePoolCreateInput({ ...ok, name: 'mirror' })).toThrow(/keeps for itself/);
		expect(() => parsePoolCreateInput({ ...ok, name: '' })).toThrow(/Give the pool a name/);
		expect(() => parsePoolCreateInput({ ...ok, groups: [] })).toThrow(/Pick the disks/);
		expect(() => parsePoolCreateInput({ ...ok, groups: [[]] })).toThrow(/Pick the disks/);
		expect(() => parsePoolCreateInput({ ...ok, groups: [['/dev/sda']] })).toThrow(/Pick the disks/);
		expect(() => parsePoolCreateInput({ ...ok, groups: [['sda', 5]] })).toThrow(/Pick the disks/);
		expect(() => parsePoolCreateInput({ ...ok, groups: 'sda' })).toThrow(InputError);
		expect(() => parsePoolCreateInput({ ...ok, acceptNoRedundancy: 'yes' })).toThrow(/true or false/);
		expect(() => parsePoolCreateInput(null)).toThrow(InputError);
		expect(() => parsePoolCreateInput([])).toThrow(InputError);
	});
});

describe('toFreeDisks', () => {
	it('keeps only name, size, type, model and rotation: never a serial, LUN or identifier', () => {
		const { disks } = toFreeDisks([raw('sdb'), raw('sda')], []);
		expect(disks.map((d) => d.name)).toEqual(['sda', 'sdb']);
		expect(Object.keys(disks[0]!).sort()).toEqual(['model', 'name', 'rotationrate', 'size', 'type']);
		expect(JSON.stringify(disks)).not.toMatch(/SECRET|LUN|serial/i);
	});
	it('leaves out a disk that carries an imported or exported pool, and remembers the pool name', () => {
		const r = toFreeDisks([raw('sda'), raw('sdb', { exported_zpool: 'old' }), raw('sdc', { imported_zpool: 'vault' })], []);
		expect(r.disks.map((d) => d.name)).toEqual(['sda']);
		expect(r.left_out).toBe(2);
		expect(r.marked_pools).toEqual(['old', 'vault']);
	});
	it('leaves out a disk found anywhere in a pool topology, even when TrueNAS calls it unused', () => {
		const pools = [{ name: 'vault', topology: { data: [{ type: 'RAIDZ2', children: [{ type: 'DISK', disk: 'sdb' }] }], log: [{ type: 'DISK', disk: 'sdc' }], spare: [], cache: [] } }];
		const r = toFreeDisks([raw('sda'), raw('sdb'), raw('sdc')], pools);
		expect(r.disks.map((d) => d.name)).toEqual(['sda']);
		expect(r.left_out).toBe(2);
	});
	it('skips rows it cannot make sense of, and answers nothing for a bad answer', () => {
		expect(toFreeDisks([null, 5, { name: 'sda' }, { name: '../x', size: 5 }, raw('sdd')], []).disks.map((d) => d.name)).toEqual(['sdd']);
		expect(toFreeDisks(undefined, undefined)).toEqual({ disks: [], left_out: 0, marked_pools: [] });
	});
	it('lists pool names', () => {
		expect(poolNames([{ name: 'vault' }, { name: 'minivault' }, {}, null])).toEqual(['vault', 'minivault']);
	});
});

describe('checkInput', () => {
	const free = toFreeDisks([raw('sda'), raw('sdb'), raw('sdc'), raw('sdd')], []);
	it('passes a plain mirror once the name is typed', () => {
		expect(checkInput(input(), free, ['vault']).blocked).toBeNull();
	});
	it('needs the pool name typed again', () => {
		expect(checkInput(input({ confirm: '' }), free, []).blocked).toMatch(/Type the pool name/);
		expect(checkInput(input({ confirm: 'Tank' }), free, []).blocked).toMatch(/Type the pool name/);
	});
	it('needs the stripe tick', () => {
		expect(checkInput(input({ type: 'STRIPE', groups: [['sda', 'sdb']] }), free, []).blocked).toMatch(/no redundancy/);
		expect(checkInput(input({ type: 'STRIPE', groups: [['sda', 'sdb']], acceptNoRedundancy: true }), free, []).blocked).toBeNull();
	});
	it('refuses a disk that is not free, a taken name and a layout that is too small', () => {
		expect(checkInput(input({ groups: [['sda', 'sdz']] }), free, []).blocked).toMatch(/sdz is not a free disk/);
		expect(checkInput(input({ name: 'vault', confirm: 'vault' }), free, ['vault']).blocked).toMatch(/already exists/);
		expect(checkInput(input({ type: 'RAIDZ1', groups: [['sda', 'sdb']] }), free, []).blocked).toMatch(/needs at least 3/);
	});
});

describe('poolCreateParams', () => {
	it('is the pool name, the data groups and encryption off, nothing else', () => {
		expect(poolCreateParams(input({ type: 'MIRROR', groups: [['sda', 'sdb'], ['sdc', 'sdd']] }))).toEqual([
			{ name: 'tank', topology: { data: [{ type: 'MIRROR', disks: ['sda', 'sdb'] }, { type: 'MIRROR', disks: ['sdc', 'sdd'] }] }, encryption: false }
		]);
	});
});

describe('the allowlist', () => {
	it('allows pool.create for writes only and disk.details and pool.validate_name for reads only; no other pool-changing method', () => {
		expect(isWriteMethod('pool.create')).toBe(true);
		expect(isReadMethod('pool.create')).toBe(false);
		expect(isReadMethod('disk.details')).toBe(true);
		expect(isWriteMethod('disk.details')).toBe(false);
		for (const m of ['pool.export', 'pool.update', 'pool.replace', 'pool.remove', 'pool.detach', 'pool.attach', 'pool.offline', 'pool.expand', 'pool.import_pool', 'boot.scrub', 'disk.wipe']) {
			expect(isWriteMethod(m), m).toBe(false);
		}
	});
});

describe('creating a pool against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('pool.create', () => 9001);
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

	it('sends exactly the one call and audits the job: requested first, then started', async () => {
		const run = await createPool(writer, actor, input({ type: 'RAIDZ1', groups: [['sda', 'sdb', 'sdc']] }));
		expect(server.calls.at(-1)).toEqual({ method: 'pool.create', params: [{ name: 'tank', topology: { data: [{ type: 'RAIDZ1', disks: ['sda', 'sdb', 'sdc'] }] }, encryption: false }] });
		expect(run.jobId).toBe(9001);
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'started']);
		expect(audit.at(-1)).toContain('create pool tank (RAIDZ1, one group, 3 disks: sda+sdb+sdc)');
	});

	it('does not send anything when the audit log cannot be written', async () => {
		setAuditSink(() => {
			throw new Error('disk full');
		});
		const before = server.calls.length;
		await expect(createPool(writer, actor, input())).rejects.toThrow();
		expect(server.calls.length).toBe(before);
	});

	it('is refused on the read connection', async () => {
		const read = new TrueNASConnection({ url: server.url, apiKey: 'write-key', allowInsecureTransport: true, isMethodAllowed: isReadMethod, allowlistName: 'read', logger: quiet });
		read.start();
		await read.waitUntilReady(2000);
		await expect(read.call('pool.create', [{ name: 'x', topology: { data: [{ type: 'STRIPE', disks: ['sda'] }] } }] as never)).rejects.toThrow(/not on the read allowlist/);
		await read.stop();
	});
});
