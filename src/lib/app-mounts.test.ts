import { describe, expect, it } from 'vitest';
import { appMounts, appsHolding, dataMounts, isInternalMount } from './app-mounts.ts';

// Trimmed from the real next-explorer on file03.
const explorer = {
	name: 'next-explorer',
	state: 'RUNNING',
	active_workloads: {
		container_details: [
			{
				service_name: 'next-explorer',
				volume_mounts: [
					{ source: '/mnt/.ix-apps/docker/volumes/d57b/_data', destination: '/cache', mode: '', type: 'volume' },
					{ source: '/mnt/.ix-apps/app_mounts/next-explorer/config', destination: '/config', mode: '', type: 'bind' },
					{ source: '/mnt/minivault', destination: '/mnt/minivault', mode: '', type: 'bind' }
				]
			},
			{
				service_name: 'permissions',
				volume_mounts: [{ source: '/mnt/minivault', destination: '/mnt/minivault', mode: '', type: 'bind' }]
			}
		]
	}
};
const rustfs = {
	name: 'rustfs',
	state: 'RUNNING',
	active_workloads: {
		container_details: [{ service_name: 'rustfs', volume_mounts: [{ source: '/mnt/vault/object-storage/minio/data', destination: '/rustfs/data0', mode: 'rw', type: 'bind' }] }]
	}
};

describe('app mounts', () => {
	it('lists each distinct mount once, with the services that have it, bind mounts first', () => {
		const mounts = appMounts(explorer);
		expect(mounts).toHaveLength(3);
		expect(mounts.at(-1)?.type).toBe('volume');
		expect(mounts.find((m) => m.source === '/mnt/minivault')?.services).toEqual(['next-explorer', 'permissions']);
	});
	it('keeps TrueNAS internals apart from host paths', () => {
		expect(appMounts(explorer).filter(isInternalMount)).toHaveLength(2);
		expect(dataMounts(explorer).map((m) => m.source)).toEqual(['/mnt/minivault']);
	});
	it('survives an app with no workload details', () => {
		expect(appMounts({})).toEqual([]);
		expect(appMounts({ active_workloads: { container_details: [{ service_name: 'x' }, null] } })).toEqual([]);
	});
});

describe('which apps hold a dataset', () => {
	it('finds an app that mounts a parent of the dataset (the datastore2 case)', () => {
		const holds = appsHolding([explorer, rustfs], '/mnt/minivault/vergeos/datastore2');
		expect(holds).toEqual([{ app: 'next-explorer', source: '/mnt/minivault', relation: 'covers', running: true }]);
	});
	it('finds an app that mounts a folder inside the dataset, and the dataset itself', () => {
		expect(appsHolding([rustfs], '/mnt/vault/object-storage')[0]?.relation).toBe('inside');
		expect(appsHolding([rustfs], '/mnt/vault/object-storage/minio/data')[0]?.relation).toBe('covers');
	});
	it('does not confuse a sibling that shares a name prefix', () => {
		expect(appsHolding([rustfs], '/mnt/vault/object')).toEqual([]);
		expect(appsHolding([explorer], '/mnt/minivault2/x')).toEqual([]);
	});
	it('reports a stopped app as not running, and ignores a dataset with no mountpoint', () => {
		expect(appsHolding([{ ...explorer, state: 'STOPPED' }], '/mnt/minivault/a')[0]?.running).toBe(false);
		expect(appsHolding([explorer], null)).toEqual([]);
	});
});
