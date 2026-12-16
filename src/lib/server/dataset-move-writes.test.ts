import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renameNameProblem, moveKind, parentName } from '../dataset-move.ts';
import type { DatasetDetail } from '../datasets.ts';
import type { SnapshotTask } from '../live.ts';
import { setAuditSink } from './audit.ts';
import {
	datasetUses,
	moveBlocked,
	parsePromoteInput,
	parseRenameInput,
	runMove,
	type DatasetUsers,
	type MoveContext,
	type MoveInput
} from './dataset-move-writes.ts';
import { toDatasetDetail } from './datasets.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

function detail(name: string, over: Partial<DatasetDetail> = {}): DatasetDetail {
	return { ...toDatasetDetail({ raw: { name, type: 'FILESYSTEM', available: { parsed: 1 } }, children: 0, snapshots: 0, attachments: [] }), ...over };
}

const task = (dataset: string, over: Partial<SnapshotTask> = {}) => ({ id: 1, dataset, recursive: false, enabled: true, exclude: [], ...over }) as unknown as SnapshotTask;

function ctx(over: Partial<MoveContext> = {}): MoveContext {
	return {
		target: detail('minivault/remora-scratch/a'),
		newParent: detail('minivault/remora-scratch'),
		existing: null,
		uses: { usedBy: [], unknown: [] },
		tasks: [],
		writable: null,
		...over
	};
}

const rename = (newName = 'minivault/remora-scratch/b'): MoveInput => ({ action: 'dataset-rename', name: 'minivault/remora-scratch/a', newName });
const promote = (accept = false): MoveInput => ({ action: 'dataset-promote', name: 'minivault/remora-scratch/c', acceptTaskSnapshots: accept });

describe('names', () => {
	it('tells a rename from a move, and keeps a dataset in its pool', () => {
		expect(parentName('tank/a/b')).toBe('tank/a');
		expect(parentName('tank/b')).toBe('tank');
		expect(moveKind('tank/a/b', 'tank/a/c')).toBe('rename');
		expect(moveKind('tank/a/b', 'tank/x/b')).toBe('move');
		expect(renameNameProblem('tank/a', 'tank/b')).toBeNull();
		expect(renameNameProblem('tank/a', 'tank/a')).toMatch(/already/);
		expect(renameNameProblem('tank/a', 'other/a')).toMatch(/stays in its pool/);
		expect(renameNameProblem('tank/a', 'tank')).toMatch(/whole name/);
		expect(renameNameProblem('tank/a', 'tank/a/b')).toMatch(/below itself/);
		expect(renameNameProblem('tank/a', 'tank/b c')).toMatch(/letters, digits/);
		expect(renameNameProblem('tank/a', 'tank/.system')).toMatch(/letters, digits|system/);
		expect(renameNameProblem('tank/a', 'tank/ix-apps/a')).toMatch(/system/);
	});
});

describe('input', () => {
	it('renames one dataset, only with its current name typed, never a pool or a system dataset', () => {
		expect(parseRenameInput({ name: 'tank/a', newName: ' tank/b ', confirm: 'tank/a' })).toEqual({ action: 'dataset-rename', name: 'tank/a', newName: 'tank/b' });
		expect(() => parseRenameInput({ name: 'tank/a', newName: 'tank/b' })).toThrow(/Type the current dataset name/);
		expect(() => parseRenameInput({ name: 'tank/a', newName: 'tank/b', confirm: 'tank/b' })).toThrow(/Type the current dataset name/);
		expect(() => parseRenameInput({ name: 'tank', newName: 'tank/b', confirm: 'tank' })).toThrow(/never renames a pool/);
		expect(() => parseRenameInput({ name: 'tank/ix-apps', newName: 'tank/b', confirm: 'tank/ix-apps' })).toThrow(/system datasets/);
		expect(() => parseRenameInput({ name: 'tank/a', newName: 'tank/b', confirm: 'tank/a', force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseRenameInput({ name: 'tank/a', newName: 'tank/b', confirm: 'tank/a', recursive: true })).toThrow(/Not accepted here: recursive/);
	});

	it('promotes one dataset, with its name typed', () => {
		expect(parsePromoteInput({ name: 'tank/c', confirm: 'tank/c' })).toEqual({ action: 'dataset-promote', name: 'tank/c', acceptTaskSnapshots: false });
		expect(parsePromoteInput({ name: 'tank/c', confirm: 'tank/c', acceptTaskSnapshots: true }).acceptTaskSnapshots).toBe(true);
		expect(() => parsePromoteInput({ name: 'tank/c' })).toThrow(/Type the dataset name/);
		expect(() => parsePromoteInput({ name: 'tank', confirm: 'tank' })).toThrow(/not a clone/);
		expect(() => parsePromoteInput({ name: 'tank/c', confirm: 'tank/c', acceptTaskSnapshots: 'yes' })).toThrow(/true or false/);
		expect(() => parsePromoteInput({ name: 'tank/c', confirm: 'tank/c', origin: 'tank/x@y' })).toThrow(/Not accepted here: origin/);
	});
});

describe('what stops a rename', () => {
	it('lets an unused filesystem be renamed or moved', () => {
		expect(moveBlocked(rename(), ctx())).toBeNull();
		expect(moveBlocked(rename('minivault/other'), ctx({ newParent: detail('minivault', { type: 'FILESYSTEM' }) }))).toBeNull();
	});

	it('refuses what is missing, taken or not an ordinary filesystem', () => {
		expect(moveBlocked(rename(), ctx({ target: null }))).toMatch(/does not exist/);
		expect(moveBlocked(rename(), ctx({ newParent: null }))).toMatch(/does not exist/);
		expect(moveBlocked(rename(), ctx({ existing: detail('minivault/remora-scratch/b') }))).toMatch(/exists already/);
		expect(moveBlocked(rename(), ctx({ target: detail('minivault/remora-scratch/a', { type: 'VOLUME' }) }))).toMatch(/Only filesystems/);
		expect(moveBlocked(rename(), ctx({ target: detail('minivault/remora-scratch/a', { locked: true }) }))).toMatch(/locked/);
		expect(moveBlocked(rename(), ctx({ target: detail('minivault/remora-scratch/a', { encrypted: true }) }))).toMatch(/encrypted/);
		expect(moveBlocked(rename(), ctx({ newParent: detail('minivault/remora-scratch', { type: 'VOLUME' }) }))).toMatch(/not a filesystem/);
		expect(moveBlocked(rename(), ctx({ newParent: detail('minivault/remora-scratch', { encrypted: true }) }))).toMatch(/encrypted/);
		expect(moveBlocked(rename(), ctx({ newParent: detail('minivault/remora-scratch', { locked: true }) }))).toMatch(/locked/);
	});

	it('refuses while anything uses it, and when a use could not be checked', () => {
		const used = detail('minivault/remora-scratch/a', { attachments: [{ type: 'NFS Share', names: ['/mnt/minivault/remora-scratch/a'] }] });
		expect(moveBlocked(rename(), ctx({ target: used }))).toMatch(/in use: nfs share/);
		expect(moveBlocked(rename(), ctx({ target: detail('minivault/remora-scratch/a', { app_holds: [{ app: 'plex', path: '/x' } as never] }) }))).toMatch(/Apps mount it: plex/);
		expect(moveBlocked(rename(), ctx({ uses: { usedBy: ['iSCSI extent e1'], unknown: [] } }))).toMatch(/iSCSI extent e1/);
		expect(moveBlocked(rename(), ctx({ uses: { usedBy: [], unknown: ['S3'] } }))).toMatch(/Could not check whether S3/);
	});

	it('refuses while a snapshot task would lose it, but not when a task above keeps covering it', () => {
		expect(moveBlocked(rename(), ctx({ tasks: [task('minivault/remora-scratch/a')] }))).toMatch(/snapshot task is set for/);
		expect(moveBlocked(rename(), ctx({ tasks: [task('minivault/remora-scratch/a/deep')] }))).toMatch(/snapshot task is set for/);
		const above = task('minivault/remora-scratch', { recursive: true });
		expect(moveBlocked(rename(), ctx({ tasks: [above] }))).toBeNull();
		expect(moveBlocked(rename('minivault/other/a'), ctx({ tasks: [above], newParent: detail('minivault/other') }))).toMatch(/would not cover the new place/);
	});

	it('refuses while the writable list holds it or would make the new name writable', () => {
		expect(moveBlocked(rename(), ctx({ writable: [{ dataset: 'minivault/remora-scratch/a', children: false }] }))).toMatch(/on the writable list/);
		expect(moveBlocked(rename(), ctx({ writable: [{ dataset: 'minivault/remora-scratch/a/x', children: false }] }))).toMatch(/on the writable list/);
		expect(moveBlocked(rename(), ctx({ writable: [{ dataset: 'minivault/remora-scratch', children: true }] }))).toMatch(/become writable/);
		expect(moveBlocked(rename(), ctx({ writable: [{ dataset: 'minivault/downloads', children: true }] }))).toBeNull();
	});
});

describe('what stops a promote', () => {
	const clone = (over: Partial<DatasetDetail> = {}) => detail('minivault/remora-scratch/c', { origin: 'minivault/remora-scratch/p@s1', ...over });

	it('promotes a clone, and nothing that is not one', () => {
		expect(moveBlocked(promote(), ctx({ target: clone() }))).toBeNull();
		expect(moveBlocked(promote(), ctx({ target: detail('minivault/remora-scratch/c') }))).toMatch(/not a clone/);
		expect(moveBlocked(promote(), ctx({ target: null }))).toMatch(/does not exist/);
		expect(moveBlocked(promote(), ctx({ target: clone({ type: 'VOLUME' }) }))).toMatch(/Only filesystems/);
		expect(moveBlocked(promote(), ctx({ target: clone({ locked: true }) }))).toMatch(/locked/);
		expect(moveBlocked(promote(), ctx({ target: clone({ origin: 'minivault/.system/p@s' }) }))).toMatch(/system dataset/);
	});

	it('needs a tick when a snapshot task covers the dataset it was cloned from', () => {
		const tasks = [task('minivault/remora-scratch/p')];
		expect(moveBlocked(promote(), ctx({ target: clone(), tasks }))).toMatch(/Tick the box/);
		expect(moveBlocked(promote(true), ctx({ target: clone(), tasks }))).toBeNull();
		expect(moveBlocked(promote(), ctx({ target: clone(), tasks: [task('minivault/elsewhere')] }))).toBeNull();
	});
});

describe('what uses a dataset by path', () => {
	const users = (over: Partial<DatasetUsers> = {}): DatasetUsers => ({
		iscsi: async () => ({ extents: [], problems: [] }),
		nvmeof: async () => ({ subsystems: [], problems: [] }),
		s3: async () => ({ buckets: [], problems: [] }),
		...over
	});

	it('finds extents, namespaces and buckets at or below the dataset, and nothing named alike', async () => {
		const found = await datasetUses(
			'tank/a',
			users({
				iscsi: async () => ({
					extents: [
						{ name: 'z', backing: 'zvol/tank/a/vol' },
						{ name: 'f', backing: '/mnt/tank/a/disk.img' },
						{ name: 'other', backing: '/mnt/tank/ab/disk.img' }
					],
					problems: []
				}),
				nvmeof: async () => ({ subsystems: [{ name: 'sub', namespaces: [{ path: 'zvol/tank/a', nsid: 1 }, { path: 'zvol/tank/b', nsid: 2 }] }], problems: [] }),
				s3: async () => ({ buckets: [{ name: 'bk', dataset: 'tank/a/s3' }, { name: 'no', dataset: 'tank/ab' }], problems: [] })
			})
		);
		expect(found.usedBy).toEqual(['iSCSI extent z', 'iSCSI extent f', 'NVMe-oF namespace of sub', 'S3 bucket bk']);
		expect(found.unknown).toEqual([]);
	});

	it('never takes a service it could not read as "not used"', async () => {
		const found = await datasetUses(
			'tank/a',
			users({
				iscsi: async () => {
					throw new Error('nope');
				},
				nvmeof: async () => ({ subsystems: [], problems: ['subsystems'] })
			})
		);
		expect(found.unknown).toEqual(['iSCSI', 'NVMe-oF']);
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
		server.handlers.set('pool.dataset.rename', () => null);
		server.handlers.set('pool.dataset.promote', () => null);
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

	it('sends a rename as the name, the new name and force (which TrueNAS 27 demands), and nothing else, and audits it', async () => {
		await runMove(writer, actor, rename());
		const sent = server.calls.filter((c) => c.method === 'pool.dataset.rename');
		expect(sent).toEqual([{ method: 'pool.dataset.rename', params: ['minivault/remora-scratch/a', { new_name: 'minivault/remora-scratch/b', force: true }] }]);
		expect(audit.at(-1)).toContain('"target":"rename dataset minivault/remora-scratch/a to minivault/remora-scratch/b","outcome":"ok"');
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok']);
	});

	it('sends a promote as the name and nothing else', async () => {
		await runMove(writer, actor, promote());
		expect(server.calls.filter((c) => c.method === 'pool.dataset.promote')).toEqual([{ method: 'pool.dataset.promote', params: ['minivault/remora-scratch/c'] }]);
		expect(audit.at(-1)).toContain('promote clone minivault/remora-scratch/c');
	});
});

describe('allowlist', () => {
	it('allows rename and promote on the write connection only, and not the other dataset methods', () => {
		for (const m of ['pool.dataset.rename', 'pool.dataset.promote']) {
			expect(isWriteMethod(m)).toBe(true);
			expect(isReadMethod(m)).toBe(false);
		}
		for (const m of ['pool.dataset.change_key', 'pool.dataset.inherit_parent_encryption_properties', 'pool.dataset.export_key', 'pool.dataset.destroy_snapshots']) expect(isWriteMethod(m)).toBe(false);
	});
});
