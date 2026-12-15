import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DatasetDetail } from '../datasets.ts';
import type { AccountQuotaRow } from '../quota.ts';
import { toAccountQuotaRows } from './account-quota.ts';
import { setAuditSink } from './audit.ts';
import { findQuotaRow, parseQuotaInput, quotaBlocked, runQuota, type QuotaInput } from './quota-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const D = 'minivault/remora-scratch/q';
const GIB = 1024 ** 3;
const target = (over: Partial<DatasetDetail> = {}) => ({ name: D, edit_blocked: null, ...over }) as DatasetDetail;
const row = (over: Partial<AccountQuotaRow> = {}): AccountQuotaRow => ({ kind: 'USER', id: 1000, name: 'nfs_user', used: 512, quota: null, ...over });
const set = (id = 'nfs_user', size = 2 * GIB): QuotaInput => ({ action: 'quota-set', name: D, kind: 'USER', id, size });
const remove = (id = 'nfs_user'): QuotaInput => ({ action: 'quota-remove', name: D, kind: 'USER', id });

describe('input', () => {
	it('takes a dataset, a kind, who and how much, and nothing else', () => {
		expect(parseQuotaInput({ action: 'quota-set', name: D, kind: 'GROUP', id: ' nfs_users ', size: GIB })).toEqual({ action: 'quota-set', name: D, kind: 'GROUP', id: 'nfs_users', size: GIB });
		expect(parseQuotaInput({ action: 'quota-set', name: D, kind: 'USER', id: 1000, size: GIB })).toMatchObject({ id: '1000' });
		expect(parseQuotaInput({ action: 'quota-remove', name: D, kind: 'USER', id: '1000' })).toEqual({ action: 'quota-remove', name: D, kind: 'USER', id: '1000' });
		expect(() => parseQuotaInput({ action: 'quota-set', name: D, kind: 'DATASET', id: 'QUOTA', size: GIB })).toThrow(/user or a group/);
		expect(() => parseQuotaInput({ action: 'quota-set', name: D, kind: 'USEROBJ', id: '1', size: GIB })).toThrow(/user or a group/);
		expect(() => parseQuotaInput({ action: 'quota-set', name: D, kind: 'USER', id: '1', size: GIB, force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseQuotaInput({ action: 'quota-remove', name: D, kind: 'USER', id: '1', size: GIB })).toThrow(/Not accepted here: size/);
		expect(() => parseQuotaInput({ action: 'quota-set', name: D, kind: 'USER', id: '0', size: GIB })).toThrow(/Root/);
		expect(() => parseQuotaInput({ action: 'quota-set', name: D, kind: 'USER', id: '5', size: 100 })).toThrow(/1 MiB/);
		expect(() => parseQuotaInput({ action: 'quota-set', name: D, kind: 'USER', id: '5' })).toThrow(/number of bytes/);
		expect(() => parseQuotaInput({ action: 'quota-wipe', name: D, kind: 'USER', id: '5' })).toThrow(/Unknown quota action/);
	});
});

describe('what stops a change', () => {
	it('works on an ordinary dataset and refuses pools, volumes, locked and system ones', () => {
		expect(quotaBlocked(set(), { target: target(), rows: [row()] })).toBeNull();
		expect(quotaBlocked(set(), { target: null, rows: [] })).toMatch(/No dataset/);
		expect(quotaBlocked(set(), { target: target({ edit_blocked: 'Only filesystems can be changed here, not volumes.' }), rows: [] })).toMatch(/not volumes/);
		expect(quotaBlocked(set(), { target: target({ name: 'minivault' }), rows: [] })).toMatch(/not a dataset/);
		expect(quotaBlocked(set(), { target: target(), rows: null })).toMatch(/could not be read/);
	});

	it('sets a new or different quota, and removes only one that exists', () => {
		expect(quotaBlocked(set('4242'), { target: target(), rows: [row()] })).toBeNull();
		expect(quotaBlocked(set('nfs_user', GIB), { target: target(), rows: [row({ quota: GIB })] })).toMatch(/already/);
		expect(quotaBlocked(set('nfs_user', 3 * GIB), { target: target(), rows: [row({ quota: GIB })] })).toBeNull();
		expect(quotaBlocked(remove(), { target: target(), rows: [row({ quota: GIB })] })).toBeNull();
		expect(quotaBlocked(remove(), { target: target(), rows: [row()] })).toMatch(/has no quota/);
		expect(quotaBlocked(remove('nobody'), { target: target(), rows: [row()] })).toMatch(/has no quota/);
	});

	it('finds a row by number or by name, among its own kind', () => {
		const rows = [row(), row({ kind: 'GROUP', id: 1000, name: 'nfs_users' })];
		expect(findQuotaRow({ kind: 'USER', id: '1000' }, rows)?.name).toBe('nfs_user');
		expect(findQuotaRow({ kind: 'GROUP', id: 'nfs_users' }, rows)?.id).toBe(1000);
		expect(findQuotaRow({ kind: 'GROUP', id: 'nfs_user' }, rows)).toBeUndefined();
	});
});

describe('TrueNAS answers', () => {
	it('become rows, with no quota when it is absent', () => {
		const raw = [
			{ quota_type: 'USER', id: 1000, name: 'nfs_user', used_bytes: 512, obj_used: 1 },
			{ quota_type: 'USER', id: 1001, name: null, used_bytes: 7, quota: 1048576 },
			{ quota_type: 'GROUP', id: 5, name: 'g', used_bytes: 1 },
			{ quota_type: 'USER', id: 'x' }
		];
		expect(toAccountQuotaRows(raw, 'USER')).toEqual([
			{ kind: 'USER', id: 1000, name: 'nfs_user', used: 512, quota: null },
			{ kind: 'USER', id: 1001, name: null, used: 7, quota: 1048576 }
		]);
		expect(toAccountQuotaRows('nope', 'USER')).toEqual([]);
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
		server.handlers.set('pool.dataset.set_quota', () => null);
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

	it('sends one entry of type USER or GROUP, 0 to remove, and audits who and how much', async () => {
		await runQuota(writer, actor, set('nfs_user', 2 * GIB));
		await runQuota(writer, actor, { action: 'quota-remove', name: D, kind: 'GROUP', id: '1000' });
		expect(server.calls.filter((c) => c.method === 'pool.dataset.set_quota')).toEqual([
			{ method: 'pool.dataset.set_quota', params: [D, [{ quota_type: 'USER', id: 'nfs_user', quota_value: 2 * GIB }]] },
			{ method: 'pool.dataset.set_quota', params: [D, [{ quota_type: 'GROUP', id: '1000', quota_value: 0 }]] }
		]);
		const targets = audit.map((l) => JSON.parse(l.slice(8)).target);
		expect(targets).toContain(`set quota of user nfs_user on ${D} to 2.00 GiB`);
		expect(targets).toContain(`remove quota of group 1000 on ${D}`);
	});
});

describe('allowlist', () => {
	it('lets the read key read quotas and the write key set them, and sends nothing else about quotas', () => {
		expect(isReadMethod('pool.dataset.get_quota')).toBe(true);
		expect(isWriteMethod('pool.dataset.get_quota')).toBe(false);
		expect(isWriteMethod('pool.dataset.set_quota')).toBe(true);
		expect(isReadMethod('pool.dataset.set_quota')).toBe(false);
	});
});
