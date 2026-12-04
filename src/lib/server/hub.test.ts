import { afterEach, describe, expect, it } from 'vitest';
import type { LiveMessage } from '../live.ts';
import { Hub, UnknownDataset } from './hub.ts';
import { FixtureClient } from './truenas/fixtures.ts';

function fixtureHub(apps: Array<Record<string, unknown>>) {
	const client = new FixtureClient({
		meta: { apiVersion: 'v25.10.5', recordedAt: '2026-12-03T00:00:00Z', boxVersion: '25.10.8' },
		calls: [
			{ method: 'system.info', params: [], result: { version: '25.10.8', hostname: 'file03' } },
			{ method: 'pool.query', params: [], result: [] },
			{ method: 'alert.list', params: [], result: [] },
			{ method: 'core.get_jobs', params: [], result: [] },
			{ method: 'sharing.smb.query', params: [], result: [{ id: 1, name: 'media', path: '/mnt/vault/media', enabled: true }] },
			{ method: 'sharing.nfs.query', params: [], result: [{ id: 2, path: '/mnt/minivault/backups', enabled: true }] },
			{ method: 'app.query', params: [], result: apps },
			{ method: 'app.upgrade_summary', params: [], result: { latest_version: '1.1.47', changelog: null } }
		],
		datasets: [],
		events: []
	});
	return new Hub({ client, mode: 'fixtures', host: 'fixtures' });
}

function snapshotAfterLoad(hub: Hub): Promise<void> {
	return new Promise((resolve) => {
		const off = hub.listen((m: LiveMessage) => {
			if (m.type === 'snapshot') {
				off();
				resolve();
			}
		});
	});
}

describe('Hub: shares and apps', () => {
	let hub: Hub;
	afterEach(() => hub?.stop());

	it('loads shares and apps, and never keeps an app config or notes', async () => {
		hub = fixtureHub([
			{
				name: 'rustfs',
				state: 'RUNNING',
				upgrade_available: true,
				config: { env: { ROOT_PASSWORD: 'hunter2' } },
				notes: 'Default login: admin / hunter2'
			}
		]);
		const loaded = snapshotAfterLoad(hub);
		hub.start();
		await loaded;
		const s = hub.snapshot();
		expect(s.smbShares.map((x) => x.name)).toEqual(['media']);
		expect(s.nfsShares.map((x) => x.path)).toEqual(['/mnt/minivault/backups']);
		expect(s.apps).toEqual([{ name: 'rustfs', state: 'RUNNING', upgrade_available: true }]);
		expect(JSON.stringify(s)).not.toContain('hunter2');
	});

	it('passes job updates on (so the writer can audit outcomes), transient ones included', async () => {
		const seen: unknown[] = [];
		const client = new FixtureClient({
			meta: { apiVersion: 'v25.10.5', recordedAt: '2026-12-04T00:00:00Z', boxVersion: '25.10.8' },
			calls: [{ method: 'core.get_jobs', params: [], result: [] }],
			datasets: [],
			events: [
				{ t: 5, update: { msg: 'changed', collection: 'core.get_jobs', id: 101, fields: { id: 101, state: 'SUCCESS', arguments: ['secret'] } } }
			]
		});
		hub = new Hub({ client, mode: 'fixtures', host: 'fixtures', onJobUpdate: (job) => seen.push(job) });
		hub.start();
		await new Promise((r) => setTimeout(r, 50));
		expect(seen[0]).toEqual({ id: 101, state: 'SUCCESS' });
	});

	it('fetches upgrade details only for installed apps', async () => {
		hub = fixtureHub([{ name: 'rustfs', state: 'RUNNING' }]);
		const loaded = snapshotAfterLoad(hub);
		hub.start();
		await loaded;
		await expect(hub.upgradeSummary('rustfs')).resolves.toMatchObject({ latest_version: '1.1.47' });
		await expect(hub.upgradeSummary('not-installed')).rejects.toThrow('No app named');
	});
});

describe('Hub: snapshots', () => {
	let hub: Hub;
	afterEach(() => hub?.stop());

	const task = {
		id: 11,
		dataset: 'vault',
		recursive: true,
		exclude: ['vault/media'],
		enabled: true,
		vmware_sync: false,
		state: { state: 'FINISHED', datetime: { $date: 1796338800000 }, last_snapshot: 'vault@auto-2026-12-04_00-00' }
	};
	const snapshot = (dataset: string, name: string, created: number) => ({
		name: `${dataset}@${name}`,
		snapshot_name: name,
		dataset,
		properties: { creation: { parsed: { $date: created } }, used: { parsed: 0 }, 'org.freenas:description': { parsed: 'private note' } },
		retention: null
	});

	function snapshotHub(events: Array<{ t: number; update: Record<string, unknown> }> = []) {
		const client = new FixtureClient({
			meta: { apiVersion: 'v25.10.5', recordedAt: '2026-12-04T00:00:00Z', boxVersion: '25.10.8' },
			calls: [
				{ method: 'pool.query', params: [], result: [{ id: 1, name: 'vault' }] },
				{ method: 'pool.snapshottask.query', params: [], result: [task] }
			],
			datasets: [],
			snapshots: [snapshot('vault', 'auto-2026-12-03_00-00', 1796252400000), snapshot('vault', 'auto-2026-12-04_00-00', 1796338800000), snapshot('vault/apps', 'manual', 1)],
			events: events as never
		});
		return new Hub({ client, mode: 'fixtures', host: 'fixtures' });
	}

	it('keeps the periodic tasks, projected to the selected fields', async () => {
		hub = snapshotHub();
		const loaded = snapshotAfterLoad(hub);
		hub.start();
		await loaded;
		expect(hub.snapshot().snapshotTasks).toEqual([{ id: 11, dataset: 'vault', recursive: true, exclude: ['vault/media'], enabled: true, state: task.state }]);
	});

	it('lists one dataset, newest first, without user properties', async () => {
		hub = snapshotHub();
		const loaded = snapshotAfterLoad(hub);
		hub.start();
		await loaded;
		const res = await hub.snapshots('vault');
		expect(res.snapshots.map((s) => s.snapshotName)).toEqual(['auto-2026-12-04_00-00', 'auto-2026-12-03_00-00']);
		expect(JSON.stringify(res)).not.toContain('private note');
	});

	it('refuses datasets outside the data pools and malformed names', async () => {
		hub = snapshotHub();
		const loaded = snapshotAfterLoad(hub);
		hub.start();
		await loaded;
		await expect(hub.snapshots('boot-pool/ROOT')).rejects.toBeInstanceOf(UnknownDataset);
		await expect(hub.snapshots('vault@auto')).rejects.toBeInstanceOf(UnknownDataset);
	});

	it('tells the browser which dataset a snapshot event touched', async () => {
		hub = snapshotHub([{ t: 20, update: { msg: 'added', collection: 'pool.snapshot.query', id: 'vault/apps@manual-2', fields: { name: 'vault/apps@manual-2' } } }]);
		const changed = new Promise<unknown>((resolve) => {
			hub.listen((m: LiveMessage) => {
				if (m.type === 'snapshots-changed') resolve(m.data);
			});
		});
		hub.start();
		await expect(changed).resolves.toEqual({ version: 1, datasets: ['vault/apps'] });
		expect(hub.snapshot().snapshotsVersion).toBe(1);
	});
});
