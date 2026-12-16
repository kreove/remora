import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkEdit, editBlocked, findVdev, type EditablePool, type PoolEditInput } from '../pool-edit.ts';
import { setAuditSink } from './audit.ts';
import { editPool, parsePoolEditInput, poolEditCall } from './pool-edit.ts';
import { InputError } from './shares.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { toDisks, toZfsPools } from './zfs.ts';
import { Writer } from './writer.ts';

const TB = 1000 ** 4;

/** A pool as TrueNAS's pool.query answers it: RAIDZ2 of four disks, a log mirror, a spare. Serial numbers are in the disk rows, as TrueNAS has them. */
function rawPool() {
	const disk = (name: string, guid: string, status = 'ONLINE') => ({ name: `${name}2`, type: 'DISK', status, guid, disk: name, path: `/dev/${name}2`, stats: { read_errors: 0, write_errors: 0, checksum_errors: 0, bytes: [0, 0, 0, 0, 0] }, children: [] });
	return {
		id: 7,
		name: 'tank',
		guid: '9999',
		status: 'ONLINE',
		healthy: true,
		autotrim: { value: 'OFF', parsed: false },
		expand: null,
		scan: null,
		topology: {
			data: [{ name: 'raidz2-0', type: 'RAIDZ2', status: 'ONLINE', guid: '100', stats: { size: 56 * TB }, children: [disk('sda', '1'), disk('sdb', '2'), disk('sdc', '3'), disk('sdd', '4')] }],
			log: [{ name: 'mirror-1', type: 'MIRROR', status: 'ONLINE', guid: '300', stats: {}, children: [disk('sdl', '301'), disk('sdm', '302')] }],
			cache: [],
			spare: [{ ...disk('sds', '400', 'AVAIL') }],
			special: [],
			dedup: []
		}
	};
}
const rawDisks = ['sda', 'sdb', 'sdc', 'sdd', 'sdl', 'sdm', 'sds'].map((name) => ({ name, model: 'TEST', type: name.startsWith('sdl') || name === 'sdm' ? 'SSD' : 'HDD', size: 14 * TB, rotationrate: 7200, bus: 'SATA', serial: 'SECRET-' + name }));
function pool(): EditablePool {
	return toZfsPools({ pools: [rawPool()], scrubs: null, disks: toDisks(rawDisks, null), roots: new Map() })[0]!;
}
const free = (name: string, size = 14 * TB, type = 'HDD') => ({ name, size, type, model: 'TEST', rotationrate: null });
const edit = (o: Partial<PoolEditInput> & Pick<PoolEditInput, 'action'>): PoolEditInput => ({ pool: 'tank', confirm: 'tank', acceptNoRedundancy: false, ...o });

describe('a pool as TrueNAS answers it', () => {
	it('is read into a layout with guids and kernel disk names, which the rules then work on', () => {
		const p = pool();
		expect(findVdev(p, '3')?.vdev.disk?.name).toBe('sdc');
		expect(findVdev(p, '300')?.role).toBe('log');
		expect(findVdev(p, '400')?.role).toBe('spare');
		expect(p.autotrim).toBe('off');
		expect(checkEdit(edit({ action: 'replace', guid: '3', disk: 'sde' }), p, [free('sde')]).problems).toEqual([]);
		expect(checkEdit(edit({ action: 'remove', guid: '300' }), p, []).problems).toEqual([]);
		expect(checkEdit(edit({ action: 'add-data', groups: [['sde', 'sdf', 'sdg', 'sdh']] }), p, ['sde', 'sdf', 'sdg', 'sdh'].map((n) => free(n))).problems).toEqual([]);
	});
	it('never carries a serial number', () => {
		expect(JSON.stringify(pool())).not.toContain('SECRET');
	});
});

describe('parsePoolEditInput', () => {
	it('takes only the fields that belong to the action', () => {
		expect(parsePoolEditInput({ pool: 'tank', action: 'replace', guid: '3', disk: 'sde', confirm: ' tank ' })).toEqual({ pool: 'tank', action: 'replace', guid: '3', disk: 'sde', confirm: 'tank', acceptNoRedundancy: false });
		expect(parsePoolEditInput({ pool: 'tank', action: 'add-data', groups: [['sde', 'sdf']] }).groups).toEqual([['sde', 'sdf']]);
		expect(parsePoolEditInput({ pool: 'tank', action: 'autotrim', enable: true }).enable).toBe(true);
		expect(parsePoolEditInput({ pool: 'tank', action: 'offline', guid: '3' }).guid).toBe('3');
	});
	it('refuses a field the action does not take: force, wipe, duplicate serials, a type, other topology', () => {
		const ok = { pool: 'tank', action: 'replace', guid: '3', disk: 'sde' };
		for (const extra of [{ force: true }, { wipe: true }, { allow_duplicate_serials: true }, { type: 'RAIDZ3' }, { topology: {} }, { preserve_settings: false }, { disks: ['sdx'] }, { enable: true }]) {
			expect(() => parsePoolEditInput({ ...ok, ...extra }), JSON.stringify(extra)).toThrow(/Not accepted here/);
		}
		expect(() => parsePoolEditInput({ pool: 'tank', action: 'detach', guid: '3', wipe: true })).toThrow(/Not accepted here: wipe/);
		expect(() => parsePoolEditInput({ pool: 'tank', action: 'add-data', groups: [['sde']], type: 'MIRROR' })).toThrow(/Not accepted here: type/);
	});
	it('refuses unknown actions, bad names, bad guids and missing fields', () => {
		expect(() => parsePoolEditInput({ pool: 'tank', action: 'export' })).toThrow(/Pick what to do/);
		expect(() => parsePoolEditInput({ pool: 'tank', action: 'destroy' })).toThrow(/Pick what to do/);
		expect(() => parsePoolEditInput({ pool: 'tank', action: 'remove-data', guid: '1' })).toThrow(/Pick what to do/);
		expect(() => parsePoolEditInput({ action: 'autotrim', enable: true })).toThrow(/Pick a pool/);
		expect(() => parsePoolEditInput({ pool: '../x', action: 'autotrim', enable: true })).toThrow(/Pick a pool/);
		expect(() => parsePoolEditInput({ pool: 'tank', action: 'replace', guid: 'sdc', disk: 'sde' })).toThrow(/Pick a disk or group/);
		expect(() => parsePoolEditInput({ pool: 'tank', action: 'replace', guid: '3', disk: '/dev/sde' })).toThrow(/Pick a disk/);
		expect(() => parsePoolEditInput({ pool: 'tank', action: 'replace', guid: '3' })).toThrow(/Missing: disk/);
		expect(() => parsePoolEditInput({ pool: 'tank', action: 'add-data' })).toThrow(/Missing: groups/);
		expect(() => parsePoolEditInput({ pool: 'tank', action: 'add-cache', disks: [] })).toThrow(/Pick the disks/);
		expect(() => parsePoolEditInput({ pool: 'tank', action: 'add-cache', disks: ['sd e'] })).toThrow(/Pick the disks/);
		expect(() => parsePoolEditInput({ pool: 'tank', action: 'autotrim', enable: 'on' })).toThrow(/true or false/);
		expect(() => parsePoolEditInput({ pool: 'tank', action: 'autotrim', enable: true, acceptNoRedundancy: 1 })).toThrow(/true or false/);
		expect(() => parsePoolEditInput(null)).toThrow(InputError);
		expect(() => parsePoolEditInput([])).toThrow(InputError);
	});
});

describe('poolEditCall: exactly one call, in exactly this shape', () => {
	const p = () => pool();
	it('adds groups in the pool\'s own layout, log, cache and spares through pool.update topology only', () => {
		expect(poolEditCall(edit({ action: 'add-data', groups: [['sde', 'sdf', 'sdg', 'sdh'], ['sdi', 'sdj', 'sdk', 'sdm']] }), 7, p())).toEqual({
			method: 'pool.update',
			params: [7, { topology: { data: [{ type: 'RAIDZ2', disks: ['sde', 'sdf', 'sdg', 'sdh'] }, { type: 'RAIDZ2', disks: ['sdi', 'sdj', 'sdk', 'sdm'] }] } }]
		});
		expect(poolEditCall(edit({ action: 'add-log', disks: ['sde'] }), 7, p())).toEqual({ method: 'pool.update', params: [7, { topology: { log: [{ type: 'STRIPE', disks: ['sde'] }] } }] });
		expect(poolEditCall(edit({ action: 'add-log', disks: ['sde', 'sdf'] }), 7, p())).toEqual({ method: 'pool.update', params: [7, { topology: { log: [{ type: 'MIRROR', disks: ['sde', 'sdf'] }] } }] });
		expect(poolEditCall(edit({ action: 'add-cache', disks: ['sde', 'sdf'] }), 7, p())).toEqual({ method: 'pool.update', params: [7, { topology: { cache: [{ type: 'STRIPE', disks: ['sde', 'sdf'] }] } }] });
		expect(poolEditCall(edit({ action: 'add-spare', disks: ['sde'] }), 7, p())).toEqual({ method: 'pool.update', params: [7, { topology: { spares: ['sde'] } }] });
	});
	it('switches automatic TRIM with that one field', () => {
		expect(poolEditCall(edit({ action: 'autotrim', enable: true }), 7, p())).toEqual({ method: 'pool.update', params: [7, { autotrim: 'ON' }] });
		expect(poolEditCall(edit({ action: 'autotrim', enable: false }), 7, p())).toEqual({ method: 'pool.update', params: [7, { autotrim: 'OFF' }] });
	});
	it('sends only the label (or the target and new disk) for the disk operations: no wipe, force or preserve flags', () => {
		expect(poolEditCall(edit({ action: 'remove', guid: '300' }), 7, p())).toEqual({ method: 'pool.remove', params: [7, { label: '300' }] });
		expect(poolEditCall(edit({ action: 'replace', guid: '3', disk: 'sde' }), 7, p())).toEqual({ method: 'pool.replace', params: [7, { label: '3', disk: 'sde' }] });
		// pool.replace wants the disk's identifier, not its name; attach takes the name
		expect(poolEditCall(edit({ action: 'replace', guid: '3', disk: 'sde' }), 7, p(), '{serial}ABC')).toEqual({ method: 'pool.replace', params: [7, { label: '3', disk: '{serial}ABC' }] });
		expect(poolEditCall(edit({ action: 'attach', guid: '100', disk: 'sde' }), 7, p())).toEqual({ method: 'pool.attach', params: [7, { target_vdev: '100', new_disk: 'sde' }] });
		expect(poolEditCall(edit({ action: 'detach', guid: '3' }), 7, p())).toEqual({ method: 'pool.detach', params: [7, { label: '3' }] });
		expect(poolEditCall(edit({ action: 'offline', guid: '3' }), 7, p())).toEqual({ method: 'pool.offline', params: [7, { label: '3' }] });
		expect(poolEditCall(edit({ action: 'online', guid: '3' }), 7, p())).toEqual({ method: 'pool.online', params: [7, { label: '3' }] });
	});
	it('refuses to build a data group for a pool whose layout it does not know', () => {
		const mixed = p();
		mixed.groups = [];
		expect(() => poolEditCall(edit({ action: 'add-data', groups: [['sde']] }), 7, mixed)).toThrow(InputError);
	});
});

describe('the allowlist', () => {
	it('lists the pool change methods for writes only; export, expand, import, wipe and the boot pool scrub stay out', () => {
		for (const m of ['pool.update', 'pool.replace', 'pool.attach', 'pool.detach', 'pool.offline', 'pool.online', 'pool.remove']) {
			expect(isWriteMethod(m), m).toBe(true);
			expect(isReadMethod(m), m).toBe(false);
		}
		for (const m of ['pool.export', 'pool.expand', 'pool.import_pool', 'pool.import_find', 'boot.scrub', 'boot.replace', 'disk.wipe', 'pool.dataset.delete']) expect(isWriteMethod(m), m).toBe(m === 'pool.dataset.delete');
	});
});

describe('changing a pool against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];
	const outcomes = () => audit.map((l) => JSON.parse(l.slice(8)).outcome);

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		for (const m of ['pool.update', 'pool.replace', 'pool.attach', 'pool.remove']) server.handlers.set(m, () => 9100);
		for (const m of ['pool.detach', 'pool.offline', 'pool.online']) server.handlers.set(m, () => true);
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

	it('a job (replace) is audited requested then started, and gives its id', async () => {
		const run = await editPool(writer, actor, edit({ action: 'replace', guid: '3', disk: 'sde' }), 7, pool());
		expect(server.calls.at(-1)).toEqual({ method: 'pool.replace', params: [7, { label: '3', disk: 'sde' }] });
		expect(run.jobId).toBe(9100);
		expect(outcomes()).toEqual(['requested', 'started']);
		expect(audit.at(-1)).toContain('replace sdc with sde in tank');
		expect(audit.join('')).not.toContain('SECRET');
	});

	it('a call that is not a job (offline) is audited requested then ok, with no job id', async () => {
		const run = await editPool(writer, actor, edit({ action: 'offline', guid: '3' }), 7, pool());
		expect(server.calls.at(-1)).toEqual({ method: 'pool.offline', params: [7, { label: '3' }] });
		expect(run.jobId).toBeNull();
		expect(outcomes()).toEqual(['requested', 'ok']);
	});

	it('every action sends its one call', async () => {
		const p = pool();
		const sent: Array<[PoolEditInput, string]> = [
			[edit({ action: 'add-data', groups: [['sde', 'sdf', 'sdg', 'sdh']] }), 'pool.update'],
			[edit({ action: 'add-log', disks: ['sde'] }), 'pool.update'],
			[edit({ action: 'add-cache', disks: ['sde'] }), 'pool.update'],
			[edit({ action: 'add-spare', disks: ['sde'] }), 'pool.update'],
			[edit({ action: 'autotrim', enable: true }), 'pool.update'],
			[edit({ action: 'remove', guid: '300' }), 'pool.remove'],
			[edit({ action: 'attach', guid: '100', disk: 'sde' }), 'pool.attach'],
			[edit({ action: 'detach', guid: '3' }), 'pool.detach'],
			[edit({ action: 'online', guid: '3' }), 'pool.online']
		];
		for (const [input, method] of sent) {
			const before = server.calls.length;
			await editPool(writer, actor, input, 7, p);
			expect(server.calls.length, input.action).toBe(before + 1);
			expect(server.calls.at(-1)!.method, input.action).toBe(method);
		}
	});

	it('does not send anything when the audit log cannot be written', async () => {
		setAuditSink(() => {
			throw new Error('disk full');
		});
		const before = server.calls.length;
		await expect(editPool(writer, actor, edit({ action: 'replace', guid: '3', disk: 'sde' }), 7, pool())).rejects.toThrow();
		expect(server.calls.length).toBe(before);
	});

	it('is refused on the read connection', async () => {
		const read = new TrueNASConnection({ url: server.url, apiKey: 'write-key', allowInsecureTransport: true, isMethodAllowed: isReadMethod, allowlistName: 'read', logger: quiet });
		read.start();
		await read.waitUntilReady(2000);
		await expect(read.call('pool.replace', [7, { label: '3', disk: 'sde' }] as never)).rejects.toThrow(/not on the read allowlist/);
		await read.stop();
	});
});

describe('what the route decides (editBlocked on a pool read fresh)', () => {
	it('gives the first problem, then the missing confirmation, then nothing', () => {
		const p = pool();
		expect(editBlocked(edit({ action: 'replace', guid: '999', disk: 'sde' }), p, [free('sde')])).toMatch(/Pick the disk to replace/);
		expect(editBlocked(edit({ action: 'replace', guid: '3', disk: 'sde', confirm: '' }), p, [free('sde')])).toMatch(/Type the pool name/);
		expect(editBlocked(edit({ action: 'replace', guid: '3', disk: 'sde' }), p, [free('sde')])).toBeNull();
		// the disk is in the pool already: TrueNAS does not list it as free, so it can not be used again
		expect(editBlocked(edit({ action: 'replace', guid: '3', disk: 'sdb' }), p, [free('sde')])).toMatch(/not a free disk/);
	});
});
