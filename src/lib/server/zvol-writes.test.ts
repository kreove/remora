import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DatasetDetail } from '../datasets.ts';
import { setAuditSink } from './audit.ts';
import { toDatasetDetail } from './datasets.ts';
import { isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import type { ZvolUsage } from '../zvol.ts';
import { parseZvolInput, runZvol, zvolBlocked, zvolUsage, type ZvolContext, type ZvolUsers } from './zvol-writes.ts';

const GiB = 1024 ** 3;
const noUsage: ZvolUsage = { usedBy: [], unknown: [] };

function detail(over: Partial<DatasetDetail> = {}): DatasetDetail {
	return {
		...toDatasetDetail({ raw: { name: 'minivault/remora-scratch', type: 'FILESYSTEM', available: { parsed: 500 * GiB } }, children: 0, snapshots: 0, attachments: [] }),
		...over
	};
}

function volume(over: Partial<DatasetDetail> = {}, size = 10 * GiB, sparse = false): DatasetDetail {
	return detail({ name: 'minivault/remora-scratch/zv', type: 'VOLUME', volume: { size, blockSize: 16384, sparse }, available: 500 * GiB, ...over });
}

describe('zvol input', () => {
	it('creates one volume under a parent, with a few settings', () => {
		expect(parseZvolInput({ action: 'zvol-create', parent: 'minivault/remora-scratch', name: 'zv', size: 10 * GiB })).toEqual({
			action: 'zvol-create',
			parent: 'minivault/remora-scratch',
			name: 'zv',
			size: 10 * GiB,
			blockSize: null,
			sparse: false,
			comments: null,
			compression: null
		});
		expect(parseZvolInput({ action: 'zvol-create', parent: 'vault', name: 'zv', size: 2 * GiB, blockSize: 65536, sparse: true, comments: ' disk ', compression: 'ZSTD' })).toMatchObject({
			blockSize: 65536,
			sparse: true,
			comments: 'disk',
			compression: 'ZSTD'
		});
		// INHERIT is the default: nothing is sent for it
		expect(parseZvolInput({ action: 'zvol-create', parent: 'vault', name: 'zv', size: GiB, compression: 'INHERIT' })).toMatchObject({ compression: null });
	});

	it('refuses bad sizes, names, block sizes and system datasets', () => {
		const base = { action: 'zvol-create', parent: 'vault', name: 'zv', size: GiB };
		expect(() => parseZvolInput({ ...base, size: 8 * 1024 ** 2 })).toThrow(/at least 16 MiB/);
		expect(parseZvolInput({ ...base, size: 16 * 1024 ** 2 })).toMatchObject({ size: 16 * 1024 ** 2 });
		expect(() => parseZvolInput({ ...base, size: GiB + 1 })).toThrow(/whole number of MiB/);
		expect(() => parseZvolInput({ ...base, size: '10G' })).toThrow(/number of bytes/);
		expect(() => parseZvolInput({ ...base, size: -5 })).toThrow(/number of bytes/);
		expect(() => parseZvolInput({ ...base, blockSize: 512 })).toThrow(/block sizes offered/);
		expect(() => parseZvolInput({ ...base, blockSize: '16K' })).toThrow(/block sizes offered/);
		expect(() => parseZvolInput({ ...base, sparse: 'yes' })).toThrow(/on or off/);
		expect(() => parseZvolInput({ ...base, name: 'a/b' })).toThrow(/letters, digits/);
		expect(() => parseZvolInput({ ...base, name: '.x' })).toThrow(/letters, digits/);
		expect(() => parseZvolInput({ ...base, parent: 'vault/.system' })).toThrow(/system datasets/);
		expect(() => parseZvolInput({ ...base, parent: 'vault/ix-apps' })).toThrow(/system datasets/);
		expect(() => parseZvolInput({ ...base, compression: 'LZ5' })).toThrow(/compression must be one of/);
		expect(() => parseZvolInput({ ...base, comments: 'a\nb' })).toThrow(/control characters/);
		expect(() => parseZvolInput({ action: 'zvol-nope' })).toThrow(/Unknown volume action/);
	});

	it('takes only the keys the action knows', () => {
		for (const extra of ['force_size', 'force', 'recursive', 'encryption', 'volsize', 'type', 'create_ancestors', 'user_properties', 'snapdev', 'reservation']) {
			expect(() => parseZvolInput({ action: 'zvol-create', parent: 'vault', name: 'zv', size: GiB, [extra]: 1 })).toThrow(new RegExp(`Not accepted here: ${extra}`));
		}
		expect(() => parseZvolInput({ action: 'zvol-grow', name: 'vault/zv', size: 2 * GiB, force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseZvolInput({ action: 'zvol-delete', name: 'vault/zv', confirm: 'vault/zv', recursive: true })).toThrow(/Not accepted here: recursive/);
	});

	it('grows and deletes one named volume, never a pool, the name typed back for a delete', () => {
		expect(parseZvolInput({ action: 'zvol-grow', name: 'vault/zv', size: 20 * GiB })).toEqual({ action: 'zvol-grow', name: 'vault/zv', size: 20 * GiB });
		expect(() => parseZvolInput({ action: 'zvol-grow', name: 'vault', size: 20 * GiB })).toThrow(/not a volume/);
		expect(parseZvolInput({ action: 'zvol-delete', name: 'vault/zv', confirm: 'vault/zv' })).toEqual({ action: 'zvol-delete', name: 'vault/zv' });
		expect(() => parseZvolInput({ action: 'zvol-delete', name: 'vault/zv' })).toThrow(/Type the volume name/);
		expect(() => parseZvolInput({ action: 'zvol-delete', name: 'vault/zv', confirm: 'vault/other' })).toThrow(/Type the volume name/);
		expect(() => parseZvolInput({ action: 'zvol-delete', name: 'vault', confirm: 'vault' })).toThrow(/never deletes a pool/);
		expect(() => parseZvolInput({ action: 'zvol-delete', name: 'vault/.system/x', confirm: 'vault/.system/x' })).toThrow(/system datasets/);
	});
});

describe('what the server decides before it sends a call', () => {
	const create = (over: Record<string, unknown> = {}) => parseZvolInput({ action: 'zvol-create', parent: 'minivault/remora-scratch', name: 'zv', size: 10 * GiB, ...over });

	it('creates under an existing, unlocked filesystem, where the name is free', () => {
		expect(zvolBlocked(create(), { parent: detail(), target: null, usage: noUsage })).toBeNull();
		expect(zvolBlocked(create(), { parent: null, target: null, usage: noUsage })).toMatch(/does not exist/);
		expect(zvolBlocked(create(), { parent: volume(), target: null, usage: noUsage })).toMatch(/not a filesystem/);
		expect(zvolBlocked(create(), { parent: detail({ locked: true }), target: null, usage: noUsage })).toMatch(/locked/);
		expect(zvolBlocked(create(), { parent: detail({ name: 'vault/.system' }), target: null, usage: noUsage })).toMatch(/system dataset/);
		expect(zvolBlocked(create(), { parent: detail(), target: volume(), usage: noUsage })).toMatch(/exists already/);
	});

	it('refuses a full-size volume that does not fit, and any volume above 80% of the space left', () => {
		const small = detail({ available: 5 * GiB });
		expect(zvolBlocked(create(), { parent: small, target: null, usage: noUsage })).toMatch(/Only 5\.00 GiB is left.*or thin/);
		// thin needs no space now, but TrueNAS keeps a volume under 80% of what is left (it refuses otherwise, unless forced, which Remora never does)
		expect(zvolBlocked(create({ sparse: true }), { parent: small, target: null, usage: noUsage })).toMatch(/under 80%/);
		expect(zvolBlocked(create({ sparse: true, size: 4 * GiB }), { parent: small, target: null, usage: noUsage })).toBeNull();
		expect(zvolBlocked(create({ size: 4 * GiB }), { parent: small, target: null, usage: noUsage })).toBeNull();
		expect(zvolBlocked(create({ size: 4200 * 1024 ** 2 }), { parent: small, target: null, usage: noUsage })).toMatch(/under 80%/);
	});

	it('grows only to a larger size that fits', () => {
		const grow = (size: number) => parseZvolInput({ action: 'zvol-grow', name: 'minivault/remora-scratch/zv', size });
		const ctx = (z: DatasetDetail | null): ZvolContext => ({ parent: null, target: z, usage: noUsage });
		expect(zvolBlocked(grow(20 * GiB), ctx(volume()))).toBeNull();
		expect(zvolBlocked(grow(10 * GiB), ctx(volume()))).toMatch(/only makes a volume larger/);
		expect(zvolBlocked(grow(5 * GiB), ctx(volume()))).toMatch(/only makes a volume larger/);
		expect(zvolBlocked(grow(20 * GiB), ctx(null))).toMatch(/does not exist/);
		expect(zvolBlocked(grow(20 * GiB), ctx(detail({ name: 'minivault/remora-scratch/zv' })))).toMatch(/not a volume/);
		expect(zvolBlocked(grow(20 * GiB), ctx(volume({ locked: true })))).toMatch(/locked/);
		expect(zvolBlocked(grow(20 * GiB), ctx(volume({ volume: { size: null, blockSize: 16384, sparse: false } })))).toMatch(/did not say/);
		// full size: the growth must fit in what is free; thin: it need not
		expect(zvolBlocked(grow(600 * GiB), ctx(volume()))).toMatch(/Growing by .* needs that much free space/);
		expect(zvolBlocked(grow(600 * GiB), ctx(volume({}, 10 * GiB, true)))).toMatch(/under 80%/);
		expect(zvolBlocked(grow(390 * GiB), ctx(volume({}, 10 * GiB, true)))).toBeNull();
		expect(zvolBlocked(grow(450 * GiB), ctx(volume({}, 10 * GiB, true)))).toMatch(/under 80%/);
	});

	it('deletes only an unused volume with no snapshots', () => {
		const del = parseZvolInput({ action: 'zvol-delete', name: 'minivault/remora-scratch/zv', confirm: 'minivault/remora-scratch/zv' });
		const ctx = (z: DatasetDetail | null, usage = noUsage): ZvolContext => ({ parent: null, target: z, usage });
		expect(zvolBlocked(del, ctx(volume()))).toBeNull();
		expect(zvolBlocked(del, ctx(null))).toMatch(/does not exist/);
		expect(zvolBlocked(del, ctx(detail({ name: 'minivault/remora-scratch/zv' })))).toMatch(/not a volume/);
		expect(zvolBlocked(del, ctx(volume({ snapshots: 2 })))).toMatch(/2 snapshots/);
		expect(zvolBlocked(del, ctx(volume({ attachments: [{ type: 'Virtual Machine', names: ['vm1'] }] })))).toMatch(/in use: virtual machine vm1/);
		expect(zvolBlocked(del, ctx(volume(), { usedBy: ['iSCSI extent esx1'], unknown: [] }))).toMatch(/in use: iSCSI extent esx1/);
		// a service that could not be read is not taken as "unused"
		expect(zvolBlocked(del, ctx(volume(), { usedBy: [], unknown: ['NVMe-oF'] }))).toMatch(/Could not check whether NVMe-oF/);
	});

	it('finds the iSCSI extents and NVMe-oF namespaces that name a volume, and says what it could not read', async () => {
		const users: ZvolUsers = {
			iscsi: async () => ({ extents: [{ name: 'esx1', backing: 'zvol/vault/zv' }, { name: 'other', backing: 'zvol/vault/other' }], problems: [] }),
			nvmeof: async () => ({ subsystems: [{ name: 'morpheus', namespaces: [{ path: 'zvol/vault/zv', nsid: 1 }, { path: '/mnt/x.img', nsid: 2 }] }], problems: [] })
		};
		expect(await zvolUsage('vault/zv', users)).toEqual({ usedBy: ['iSCSI extent esx1', 'NVMe-oF namespace 1 of morpheus'], unknown: [] });
		expect(await zvolUsage('vault/free', users)).toEqual({ usedBy: [], unknown: [] });
		const broken: ZvolUsers = { iscsi: async () => ({ extents: [], problems: ['Extents: boom'] }), nvmeof: async () => Promise.reject(new Error('down')) };
		expect(await zvolUsage('vault/zv', broken)).toEqual({ usedBy: [], unknown: ['iSCSI', 'NVMe-oF'] });
	});
});

describe('volume details from TrueNAS', () => {
	it('reads a volume\'s size, block size and whether it is thin (no reservation), and none for a filesystem', () => {
		const z = toDatasetDetail({
			raw: { name: 'tank/vm1', type: 'VOLUME', volsize: { parsed: 10737418240, rawvalue: '10737418240' }, volblocksize: { parsed: 16384, rawvalue: '16384', value: '16K' }, refreservation: { parsed: null, rawvalue: '0', value: null } },
			children: 0,
			snapshots: 0,
			attachments: []
		});
		expect(z.volume).toEqual({ size: 10737418240, blockSize: 16384, sparse: true });
		const thick = toDatasetDetail({ raw: { name: 'tank/vm2', type: 'VOLUME', volsize: { parsed: GiB }, refreservation: { parsed: GiB + 4096, rawvalue: String(GiB + 4096) } }, children: 0, snapshots: 0, attachments: [] });
		expect(thick.volume).toEqual({ size: GiB, blockSize: null, sparse: false });
		expect(detail().volume).toBeNull();
	});
});

describe('volume writes against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('pool.dataset.update', () => ({}));
		server.handlers.set('pool.dataset.create', () => ({}));
		server.handlers.set('pool.dataset.delete', () => true);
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

	const ctx: ZvolContext = { parent: detail(), target: null, usage: noUsage };

	it('creates a full-size volume with only the fields it names, never force_size', async () => {
		await runZvol(writer, actor, parseZvolInput({ action: 'zvol-create', parent: 'minivault/remora-scratch', name: 'zv', size: 10 * GiB }), ctx);
		expect(server.calls.at(-1)).toEqual({
			method: 'pool.dataset.create',
			params: [{ name: 'minivault/remora-scratch/zv', type: 'VOLUME', volsize: 10 * GiB, sparse: false, create_ancestors: false }]
		});
		expect(audit.at(-1)).toContain('create volume minivault/remora-scratch/zv (10.0 GiB, full size)');
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok']);
	});

	it('sends the block size, thin setting, comment and compression only when chosen, and keeps the comment out of the audit', async () => {
		await runZvol(writer, actor, parseZvolInput({ action: 'zvol-create', parent: 'vault', name: 'zv', size: 2 * GiB, blockSize: 65536, sparse: true, comments: 'secret-looking text', compression: 'LZ4' }), ctx);
		expect(server.calls.at(-1)).toEqual({
			method: 'pool.dataset.create',
			params: [{ name: 'vault/zv', type: 'VOLUME', volsize: 2 * GiB, sparse: true, create_ancestors: false, volblocksize: '64K', comments: 'secret-looking text', compression: 'LZ4' }]
		});
		const last = audit.at(-1)!;
		expect(last).toContain('thin, 64K blocks, comment, compression LZ4');
		expect(last).not.toContain('secret-looking');
	});

	it('grows with the new size and nothing else', async () => {
		await runZvol(writer, actor, parseZvolInput({ action: 'zvol-grow', name: 'minivault/remora-scratch/zv', size: 20 * GiB }), { parent: null, target: volume(), usage: noUsage });
		expect(server.calls.at(-1)).toEqual({ method: 'pool.dataset.update', params: ['minivault/remora-scratch/zv', { volsize: 20 * GiB }] });
		expect(audit.at(-1)).toContain('grow volume minivault/remora-scratch/zv from 10.0 GiB to 20.0 GiB');
	});

	it('deletes one volume, not recursively and not forced', async () => {
		await runZvol(writer, actor, parseZvolInput({ action: 'zvol-delete', name: 'minivault/remora-scratch/zv', confirm: 'minivault/remora-scratch/zv' }), { parent: null, target: volume(), usage: noUsage });
		expect(server.calls.at(-1)).toEqual({ method: 'pool.dataset.delete', params: ['minivault/remora-scratch/zv', { recursive: false, force: false }] });
		expect(audit.at(-1)).toContain('"target":"delete volume minivault/remora-scratch/zv","outcome":"ok"');
	});
});
