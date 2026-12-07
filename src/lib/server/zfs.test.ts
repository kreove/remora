import { describe, expect, it } from 'vitest';
import { toDisks, toSettings, toUsage, toZfsPools } from './zfs.ts';

/** Trimmed from file03's `vault` (2026-12-06). */
const stats = (over: Record<string, unknown> = {}) => ({
	read_errors: 0,
	write_errors: 0,
	checksum_errors: 0,
	ops: [0, 1, 2, 0, 0, 0, 0],
	bytes: [0, 232111763456, 3319484416, 0, 0, 0, 0],
	size: 0,
	allocated: 0,
	fragmentation: 0,
	configured_ashift: 12,
	...over
});

const vault = {
	id: 4,
	name: 'vault',
	guid: '3379552271718019431',
	status: 'ONLINE',
	path: '/mnt/vault',
	scan: { function: 'SCRUB', state: 'FINISHED', start_time: { $date: 1795906802000 }, end_time: { $date: 1796001913000 }, percentage: 99.99, bytes_processed: 68209454800896, bytes_to_process: 68209353220096, errors: 0, total_secs_left: null },
	expand: null,
	healthy: true,
	warning: false,
	status_code: 'OK',
	status_detail: null,
	size: 69990787055616,
	allocated: 67227360804864,
	free: 2763426250752,
	freeing: 0,
	dedup_table_size: 0,
	dedup_table_quota: 'auto',
	fragmentation: '24',
	autotrim: { value: 'off', rawvalue: 'off', parsed: 'off', source: 'DEFAULT' },
	topology: {
		data: [
			{
				name: 'raidz1-0',
				type: 'RAIDZ1',
				guid: '1',
				status: 'ONLINE',
				stats: stats({ size: 69990787055616, allocated: 67227360804864, fragmentation: 24 }),
				children: [
					{ name: 'ece99495', type: 'DISK', guid: '2', status: 'ONLINE', stats: stats(), children: [], device: 'sdc1', disk: 'sdc' },
					{ name: '861fdd20', type: 'DISK', guid: '3', status: 'ONLINE', stats: stats({ checksum_errors: 4 }), children: [], device: 'sdb1', disk: 'sdb' }
				]
			}
		],
		log: [],
		cache: [],
		spare: [],
		special: [],
		dedup: []
	}
};

const root = {
	compression: { parsed: 'lz4', rawvalue: 'lz4', value: 'LZ4', source: 'LOCAL', source_info: null },
	sync: { parsed: 'disabled', rawvalue: 'disabled', value: 'DISABLED', source: 'LOCAL', source_info: null },
	quota: { parsed: null, rawvalue: '0', value: null, source: 'DEFAULT', source_info: null },
	recordsize: { parsed: 131072, rawvalue: '131072', value: '128K', source: 'DEFAULT', source_info: null },
	usedbydataset: { parsed: 170144, rawvalue: '170144', value: '166.16 KiB', source: 'NONE', source_info: null },
	usedbychildren: { parsed: 53632968583952, rawvalue: '53632968583952', value: '48.78 TiB', source: 'NONE', source_info: null }
};

const disks = toDisks(
	[
		{ name: 'sdc', model: 'TOSHIBA_MG07ACA14TE', type: 'HDD', size: 14000519643136, rotationrate: 7200, bus: 'ATA' },
		{ name: 'sdb', model: 'WDC_WD140EDFZ-11A0VA0', type: 'HDD', size: 14000519643136, rotationrate: 5400, bus: 'ATA' },
		{ name: 'sdh', model: 'INTEL_SSDSA2M160G2GC', type: 'SSD', size: 160041885696, rotationrate: null, bus: 'ATA' }
	],
	{ sdc: 27, sdb: 26, sdh: null }
);

const NOW = Date.UTC(2026, 11, 6);

describe('the ZFS page data', () => {
	it('reads the disks without serial numbers, with readable models and temperatures', () => {
		expect(disks.get('sdc')).toEqual({ name: 'sdc', model: 'TOSHIBA MG07ACA14TE', type: 'HDD', size: 14000519643136, rpm: 7200, bus: 'ATA', temperature: 27 });
		expect(disks.get('sdh')?.temperature).toBeNull();
		expect(Object.keys(disks.get('sdc')!)).not.toContain('serial');
	});

	it('shapes a pool: health, scan, vdev tree with disks, scrub schedule, settings', () => {
		const scrubs = [{ pool: 4, pool_name: 'vault', enabled: true, threshold: 35, schedule: { minute: '00', hour: '00', dom: '*', month: '*', dow: '7' } }];
		const [p] = toZfsPools({ pools: [vault], scrubs, disks, roots: new Map([['vault', root]]) }, NOW);
		expect(p).toMatchObject({ name: 'vault', status: 'ONLINE', healthy: true, fragmentation: 24, autotrim: 'off', dedupTableQuota: 'auto', expanding: false, path: '/mnt/vault' });
		expect(p!.scan).toMatchObject({ kind: 'SCRUB', state: 'FINISHED', errors: 0, endedAt: 1796001913000 });
		expect(p!.scrub).toMatchObject({ enabled: true, thresholdDays: 35, when: 'weekly on Sun at 00:00' });
		expect(p!.groups.map((g) => g.role)).toEqual(['data']);
		const top = p!.groups[0]!.vdevs[0]!;
		expect(top).toMatchObject({ type: 'RAIDZ1', size: 69990787055616, fragmentation: 24, ashift: 12 });
		expect(top.children[0]!.disk).toMatchObject({ name: 'sdc', model: 'TOSHIBA MG07ACA14TE' });
		expect(top.children[0]).toMatchObject({ bytesRead: 232111763456, bytesWritten: 3319484416, size: null, device: 'sdc1' });
		expect(top.children[1]!.checksumErrors).toBe(4);
	});

	it('turns what is worth a look into notes', () => {
		const [p] = toZfsPools({ pools: [vault], scrubs: [], disks, roots: new Map([['vault', root]]) }, NOW);
		const texts = p!.notes.map((n) => n.text);
		expect(texts).toContain('sdb: 0 read, 0 write and 4 checksum errors.');
		expect(texts).toContain('No scrub is scheduled for this pool.');
		expect(texts.some((t) => /Sync writes are disabled/.test(t))).toBe(true);
	});

	it('keeps going when parts are missing', () => {
		const [p] = toZfsPools({ pools: [{ name: 'tiny', status: 'ONLINE', topology: {} }], scrubs: null, disks: new Map(), roots: new Map() }, NOW);
		expect(p).toMatchObject({ name: 'tiny', groups: [], scan: null, scrub: null, settings: [], usage: [], fragmentation: null });
		expect(toZfsPools({ pools: null, scrubs: null, disks: new Map(), roots: new Map() })).toEqual([]);
	});

	it('reads the root dataset’s settings with where each comes from, and the space breakdown', () => {
		expect(toSettings(root)).toEqual([
			{ key: 'compression', label: 'Compression', value: 'LZ4', source: 'local' },
			{ key: 'recordsize', label: 'Record size', value: '128K', source: 'default' },
			{ key: 'sync', label: 'Sync writes', value: 'DISABLED', source: 'local' },
			{ key: 'quota', label: 'Quota', value: 'none', source: 'default' }
		]);
		expect(toUsage(root)).toEqual([
			{ key: 'usedbydataset', label: 'The root dataset itself', bytes: 170144 },
			{ key: 'usedbychildren', label: 'Datasets below it', bytes: 53632968583952 }
		]);
	});
});
