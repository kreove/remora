import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { accessBlocked, createReadOnlyExport, describeAccess, EXPORT_COMMENT, findExport, parseExportHosts, parseExportRequest } from './files-access.ts';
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

	const base = { detail: dataset, filesConfigured: true, mounted: false, shares: [], hosts: nodes, server: '10.2.110.23' };

	it('not exported, not mounted: offers the export and the volume', () => {
		const a = describeAccess(base);
		expect(a).toMatchObject({ configured: true, blocked: null, mounted: false, export: null, hosts: nodes });
		expect(a.snippet).toContain('mountPath: /files/minivault/new-data');
		expect(a.snippet).toContain('server: 10.2.110.23');
	});

	it('exported but not mounted: shows the share and still the volume', () => {
		const a = describeAccess({ ...base, shares: [share('/mnt/minivault/new-data')] });
		expect(a.export?.id).toBe(7);
		expect(a.snippet).not.toBeNull();
	});

	it('mounted: nothing missing, no snippet', () => {
		expect(describeAccess({ ...base, mounted: true }).snippet).toBeNull();
	});

	it('blocked: no export looked up, no snippet', () => {
		const a = describeAccess({ ...base, detail: { ...dataset, locked: true }, shares: [share('/mnt/minivault/new-data')] });
		expect(a).toMatchObject({ blocked: expect.stringMatching(/locked/), export: null, snippet: null });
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
