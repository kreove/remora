import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { accessBlocked, createReadOnlyExport, describeAccess, EXPORT_COMMENT, findExport, folderNotice, NOT_REACHABLE_NOTICE, parseExportHosts, parseExportRequest } from './files-access.ts';
import { InputError } from './shares.ts';
import { isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const dataset = { name: 'minivault/new-data', type: 'FILESYSTEM', locked: false, mountpoint: '/mnt/minivault/new-data' };
const nodes = ['10.2.110.221', '10.2.110.222'];

describe('export hosts', () => {
	it('reads a comma or space separated list, once each', () => {
		expect(parseExportHosts('10.2.110.221, 10.2.110.222 10.2.110.221')).toEqual(['10.2.110.221', '10.2.110.222']);
		expect(parseExportHosts('')).toEqual([]);
		expect(parseExportHosts(undefined)).toEqual([]);
	});

	it('refuses wildcards and anything that is not a host', () => {
		expect(() => parseExportHosts('*')).toThrow(/wildcard/);
		expect(() => parseExportHosts('10.2.*')).toThrow(/wildcard/);
		expect(() => parseExportHosts('10.2.110.1/24')).toThrow(InputError);
	});
});

describe('which datasets can be offered', () => {
	it('blocks volumes, system datasets, locked ones and odd mountpoints', () => {
		expect(accessBlocked(dataset)).toBeNull();
		expect(accessBlocked({ ...dataset, type: 'VOLUME' })).toMatch(/filesystems/);
		expect(accessBlocked({ ...dataset, name: 'vault/.system/cores', mountpoint: '/mnt/vault/.system/cores' })).toMatch(/system dataset/);
		expect(accessBlocked({ ...dataset, name: 'vault/ix-apps/x', mountpoint: '/mnt/vault/ix-apps/x' })).toMatch(/system dataset/);
		expect(accessBlocked({ ...dataset, locked: true })).toMatch(/locked/);
		expect(accessBlocked({ ...dataset, mountpoint: '/elsewhere' })).toMatch(/not \/mnt\/minivault\/new-data/);
		expect(accessBlocked({ ...dataset, mountpoint: null })).toMatch(/none/);
	});

	it('takes one dataset name and nothing else', () => {
		expect(parseExportRequest({ name: 'minivault/new-data' })).toEqual({ name: 'minivault/new-data' });
		expect(() => parseExportRequest({ name: 'minivault/new-data', hosts: ['*'] })).toThrow(/Not accepted here: hosts/);
		expect(() => parseExportRequest({ name: 'minivault/new data' })).toThrow(/Pick a dataset/);
		expect(() => parseExportRequest({ name: '/mnt/minivault' })).toThrow(/Pick a dataset/);
		expect(() => parseExportRequest(null)).toThrow(InputError);
	});
});

describe('what is missing', () => {
	const share = (path: string, over: object = {}) => ({ id: 7, path, enabled: true, ro: true, hosts: nodes, ...over });

	it('finds a share for exactly the dataset path, not for its parent or child', () => {
		expect(findExport([share('/mnt/minivault'), share('/mnt/minivault/new-data/sub')], '/mnt/minivault/new-data')).toBeNull();
		expect(findExport([share('/mnt/minivault/new-data/')], '/mnt/minivault/new-data')).toEqual({ id: 7, enabled: true, ro: true, hosts: nodes });
		expect(findExport([share('/mnt/minivault/new-data', { id: 1, enabled: false }), share('/mnt/minivault/new-data', { id: 2 })], '/mnt/minivault/new-data')?.id).toBe(2);
	});

	const base = { detail: dataset, filesConfigured: true, folder: true, mounted: false, shares: [], hosts: nodes };

	it('on a server whose pools are not mounted in the pod yet the section is still offered, with folder false', () => {
		expect(describeAccess({ ...base, folder: false })).toMatchObject({ configured: true, folder: false, blocked: null, mounted: false, export: null, hosts: nodes });
		expect(describeAccess({ ...base, folder: false, shares: [share('/mnt/minivault/new-data')] }).export?.id).toBe(7);
	});

	it('not exported, not mounted: offers the export and the volume', () => {
		const a = describeAccess(base);
		expect(a).toMatchObject({ configured: true, blocked: null, mounted: false, export: null, hosts: nodes });
	});

	it('exported but not mounted: shows the share and still the volume', () => {
		const a = describeAccess({ ...base, shares: [share('/mnt/minivault/new-data')] });
		expect(a.export?.id).toBe(7);
	});

	it('mounted: nothing missing', () => {
		expect(describeAccess({ ...base, mounted: true })).toMatchObject({ mounted: true, blocked: null });
	});

	it('blocked: no export looked up', () => {
		const a = describeAccess({ ...base, detail: { ...dataset, locked: true }, shares: [share('/mnt/minivault/new-data')] });
		expect(a).toMatchObject({ blocked: expect.stringMatching(/locked/), export: null });
	});
});

describe('creating the export against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('sharing.nfs.create', ([data]) => ({ id: 99, ...(data as object) }));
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

	it('sends a read-only share on the dataset path for exactly the given hosts, and nothing about user mapping', async () => {
		await createReadOnlyExport(writer, actor, 'minivault/new-data', nodes);
		expect(server.calls.at(-1)).toEqual({
			method: 'sharing.nfs.create',
			params: [{ path: '/mnt/minivault/new-data', ro: true, enabled: true, hosts: nodes, comment: EXPORT_COMMENT }]
		});
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok']);
	});

	it('refuses to make an export for no hosts', () => {
		expect(() => createReadOnlyExport(writer, actor, 'minivault/new-data', [])).toThrow(/No hosts/);
		expect(server.calls.some((c) => c.method === 'sharing.nfs.create')).toBe(false);
	});
});

describe('folderNotice', () => {
	const ok = (mount: boolean | null, dataset: boolean) => ({ isMount: async () => mount, isDataset: async () => dataset });
	const empty = { path: '/minivault/new-data', entries: 0, truncated: false };
	it('says so for an empty folder that is a dataset but not a mount of its own', async () => {
		expect(await folderNotice({ ...empty, ...ok(false, true) })).toBe(NOT_REACHABLE_NOTICE);
	});
	it('says nothing for anything else', async () => {
		expect(await folderNotice({ ...empty, ...ok(true, true) })).toBeNull(); // a mounted (empty) dataset
		expect(await folderNotice({ ...empty, ...ok(false, false) })).toBeNull(); // a plain empty folder
		expect(await folderNotice({ ...empty, ...ok(null, true) })).toBeNull();
		expect(await folderNotice({ ...empty, entries: 3, ...ok(false, true) })).toBeNull();
		expect(await folderNotice({ ...empty, truncated: true, ...ok(false, true) })).toBeNull();
		expect(await folderNotice({ ...empty, path: '/minivault', ...ok(false, true) })).toBeNull(); // a pool
		expect(await folderNotice({ ...empty, path: '/', ...ok(false, true) })).toBeNull();
	});
	it('does not ask TrueNAS unless the folder is empty, below a pool, and not a mount', async () => {
		let asked = 0;
		const dataset = async () => {
			asked++;
			return true;
		};
		await folderNotice({ ...empty, entries: 5, isMount: async () => false, isDataset: dataset });
		await folderNotice({ ...empty, isMount: async () => true, isDataset: dataset });
		await folderNotice({ ...empty, path: '/vault', isMount: async () => false, isDataset: dataset });
		expect(asked).toBe(0);
		await folderNotice({ ...empty, isMount: async () => false, isDataset: dataset });
		expect(asked).toBe(1);
	});
});
