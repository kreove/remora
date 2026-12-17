import { describe, expect, it } from 'vitest';
import { ashiftText, describeVdev, poolNotes, redundancy, scanText, scrubScheduleFrom, scrubScheduleText, type ZfsPool, type ZfsVdev } from './zfs.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 6);

function vdev(over: Partial<ZfsVdev> = {}): ZfsVdev {
	return {
		name: 'disk',
		type: 'DISK',
		status: 'ONLINE',
		guid: '1',
		readErrors: 0,
		writeErrors: 0,
		checksumErrors: 0,
		bytesRead: 0,
		bytesWritten: 0,
		size: null,
		allocated: null,
		fragmentation: null,
		ashift: 12,
		disk: null,
		device: null,
		children: [],
		...over
	};
}

function raidz(disks: number, over: Partial<ZfsVdev> = {}): ZfsVdev {
	return vdev({ name: 'raidz1-0', type: 'RAIDZ1', children: Array.from({ length: disks }, (_, i) => vdev({ name: `d${i}`, guid: `g${i}` })), ...over });
}

function pool(over: Partial<Omit<ZfsPool, 'notes'>> = {}): Omit<ZfsPool, 'notes'> {
	return {
		id: 1,
		name: 'vault',
		guid: '1',
		path: '/mnt/vault',
		status: 'ONLINE',
		statusCode: 'OK',
		statusDetail: null,
		healthy: true,
		warning: false,
		size: 100,
		allocated: 50,
		free: 50,
		freeing: 0,
		fragmentation: 20,
		autotrim: 'off',
		dedupTableSize: 0,
		dedupTableQuota: 'auto',
		upgraded: true,
		expanding: false,
		scan: { kind: 'SCRUB', state: 'FINISHED', percentage: 100, startedAt: NOW - 11 * DAY, endedAt: NOW - 10 * DAY, errors: 0, bytesProcessed: 1, bytesToProcess: 1, secondsLeft: null },
		scrub: { id: 1, description: '', cron: { minute: '0', hour: '0', dom: '*', month: '*', dow: '7' }, enabled: true, thresholdDays: 35, when: 'weekly on Sun at 00:00' },
		groups: [{ role: 'data', vdevs: [raidz(5)] }],
		settings: [{ key: 'sync', label: 'Sync writes', value: 'STANDARD', source: 'default' }],
		usage: [],
		...over
	};
}

describe('redundancy', () => {
	it('counts how many disks may fail', () => {
		expect(redundancy(raidz(5))).toBe(1);
		expect(redundancy({ type: 'RAIDZ3', children: [] })).toBe(3);
		expect(redundancy({ type: 'MIRROR', children: [vdev(), vdev(), vdev()] })).toBe(2);
		expect(redundancy({ type: 'DISK', children: [] })).toBe(0);
		expect(redundancy({ type: 'DRAID2:4d:7c:0s', children: [] })).toBeNull();
	});

	it('describes a vdev in words', () => {
		expect(describeVdev(raidz(5))).toBe('RAIDZ1 · 5 disks · 1 may fail');
		expect(describeVdev({ type: 'DISK', children: [] })).toBe('DISK · 1 disk · no redundancy');
	});
});

describe('text helpers', () => {
	it('names sector sizes by ashift', () => {
		expect(ashiftText([12, 12, null])).toBe('12 (4 KiB)');
		expect(ashiftText([9, 12])).toBe('9 (512 B), 12 (4 KiB)');
		expect(ashiftText([])).toBe('–');
	});

	it('says what the last scan was', () => {
		expect(scanText(null)).toMatch(/No scrub or resilver recorded/);
		expect(scanText(pool().scan, NOW)).toBe('Scrub finished 10 days ago, 0 errors');
		expect(scanText({ ...pool().scan!, state: 'SCANNING', percentage: 42.4 }, NOW)).toBe('Scrub running · 42%');
	});

	it('writes the scrub schedule in words, with Sunday as 7 or 0', () => {
		const s = scrubScheduleFrom({ enabled: true, threshold: 35, schedule: { minute: '00', hour: '00', dom: '*', month: '*', dow: '7' } });
		expect(s).toEqual({ id: null, description: '', cron: { minute: '0', hour: '0', dom: '*', month: '*', dow: '7' }, enabled: true, thresholdDays: 35, when: 'weekly on Sun at 00:00' });
		expect(scrubScheduleText(s)).toBe('weekly on Sun at 00:00 (waits 35 days between scrubs)');
		expect(scrubScheduleText({ ...s, enabled: false })).toMatch(/^Switched off/);
		expect(scrubScheduleText(null)).toBe('No scrub scheduled');
	});
});

describe('pool notes', () => {
	it('has nothing to say about a healthy, recently scrubbed pool', () => {
		expect(poolNotes(pool(), NOW)).toEqual([]);
	});

	it('reports a pool that is not online, with TrueNAS’s own detail', () => {
		const n = poolNotes(pool({ status: 'DEGRADED', healthy: false, statusDetail: 'One device is faulted' }), NOW);
		expect(n[0]).toEqual({ tone: 'bad', text: 'The pool is DEGRADED: One device is faulted' });
	});

	it('names a disk with errors or one that is not online', () => {
		const bad = raidz(3);
		bad.children[1] = vdev({ name: 'x', guid: 'x', readErrors: 2, checksumErrors: 1, disk: { name: 'sdc', model: null, type: null, size: null, rpm: null, bus: null, temperature: null } });
		bad.children[2] = vdev({ name: 'y', guid: 'y', status: 'FAULTED', device: 'sdd1' });
		const n = poolNotes(pool({ groups: [{ role: 'data', vdevs: [bad] }] }), NOW);
		expect(n).toContainEqual({ tone: 'warn', text: 'sdc: 2 read, 0 write and 1 checksum errors.' });
		expect(n).toContainEqual({ tone: 'bad', text: 'sdd1 is FAULTED.' });
	});

	it('warns about a stripe, a missing or switched-off schedule, an old scrub and disabled sync', () => {
		expect(poolNotes(pool({ groups: [{ role: 'data', vdevs: [vdev({ name: 'sda' })] }] }), NOW).map((n) => n.text)).toEqual(['sda has no redundancy: one failed disk loses the pool.']);
		expect(poolNotes(pool({ scrub: null }), NOW).map((n) => n.text)).toEqual(['No scrub is scheduled for this pool.']);
		expect(poolNotes(pool({ scrub: { id: 1, description: '', cron: { minute: '0', hour: '0', dom: '*', month: '*', dow: '7' }, enabled: false, thresholdDays: 35, when: 'x' } }), NOW).map((n) => n.text)).toEqual(['The scrub schedule is switched off.']);
		const old = pool().scan!;
		expect(poolNotes(pool({ scan: { ...old, endedAt: NOW - 70 * DAY } }), NOW).map((n) => n.text)).toEqual(['The last scrub finished 70 days ago.']);
		expect(poolNotes(pool({ scan: { ...old, endedAt: NOW - 45 * DAY } }), NOW)).toEqual([]);
		expect(poolNotes(pool({ settings: [{ key: 'sync', label: 'Sync writes', value: 'DISABLED', source: 'local' }] }), NOW)[0]?.text).toMatch(/Sync writes are disabled/);
	});

	it('reports scan errors and a running scan', () => {
		const s = pool().scan!;
		expect(poolNotes(pool({ scan: { ...s, errors: 3 } }), NOW)).toContainEqual({ tone: 'bad', text: 'The last scrub found 3 errors.' });
		expect(poolNotes(pool({ scan: { ...s, state: 'SCANNING', percentage: 10 } }), NOW)[0]).toEqual({ tone: 'info', text: 'Scrub running · 10%.' });
	});
});
