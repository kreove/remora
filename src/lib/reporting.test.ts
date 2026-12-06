import { describe, expect, it } from 'vitest';
import { bridgeGaps, bucketize, niceBinaryTicks, sampleInterval, formatUptime, formatValue, gridTimes, isGroup, isRange, lastValue, niceTicks, tickLabel, timeTicks } from './reporting.ts';

describe('bucketize', () => {
	it('averages the points in each bucket and leaves gaps as null', () => {
		const rows = [
			[0, 1],
			[1, 3],
			[2, 5],
			[8, 10],
			[9, 20]
		];
		expect(bucketize(rows, 1, 0, 10, 5)).toEqual([2, 5, null, null, 15]);
	});

	it('reads the column asked for, skips junk, and puts the very last second in the last bucket', () => {
		const rows = [
			[0, 1, 100],
			[10, 2, 200],
			['x', 3, 300],
			[5, null, 'n/a'],
			[5, 'a', NaN]
		];
		expect(bucketize(rows, 2, 0, 10, 2)).toEqual([100, 200]);
		expect(bucketize(rows, 1, 0, 10, 2)).toEqual([1, 2]);
	});

	it('is all null when there is no time span', () => {
		expect(bucketize([[1, 1]], 1, 5, 5, 3)).toEqual([null, null, null]);
	});

	it('puts a grid of timestamps in the middle of each bucket', () => {
		expect(gridTimes(0, 100, 4)).toEqual([13, 38, 63, 88]);
	});
});

describe('axes', () => {
	it('chooses round tick values', () => {
		expect(niceTicks(0, 100)).toEqual([0, 20, 40, 60, 80, 100]);
		expect(niceTicks(0, 10)).toEqual([0, 2, 4, 6, 8, 10]);
		expect(niceTicks(25, 41)).toEqual([25, 30, 35, 40]);
		expect(niceTicks(0, 0.5, 5)[0]).toBe(0);
		expect(niceTicks(3, 3)[0]).toBe(3);
	});

	it('puts time ticks on round local times', () => {
		// UTC+0: a day from 03:10 to 03:10 the next day, six ticks at most -> every 6 hours
		const start = Date.UTC(2026, 11, 5, 3, 10) / 1000;
		const end = start + 86400;
		const ticks = timeTicks(start, end, 6, 0);
		expect(ticks.map((t) => new Date(t * 1000).toISOString().slice(11, 16))).toEqual(['06:00', '12:00', '18:00', '00:00']);
		// the same moments in UTC+1 are round in local time
		const local = timeTicks(start, end, 6, 3600);
		expect(local.every((t) => (t + 3600) % 21600 === 0)).toBe(true);
	});

	it('labels ticks by what fits the range', () => {
		const t = new Date(2026, 11, 5, 14, 30).getTime() / 1000;
		expect(tickLabel(t, 'HOUR')).toBe('14:30');
		expect(tickLabel(t, 'DAY')).toBe('14:30');
		expect(tickLabel(t, 'WEEK')).toBe('5 Dec');
		expect(tickLabel(t, 'YEAR')).toBe('Dec 26');
		expect(tickLabel(new Date(2026, 11, 5, 0, 0).getTime() / 1000, 'DAY')).toBe('5 Dec');
	});
});

describe('formatting', () => {
	it('writes values in their unit', () => {
		expect(formatValue(null, 'percent')).toBe('–');
		expect(formatValue(1.75, 'percent')).toBe('1.8%');
		expect(formatValue(25.4, 'percent')).toBe('25%');
		expect(formatValue(0, 'percent')).toBe('0%');
		expect(formatValue(6.4e9, 'bytes')).toBe('5.96 GiB');
		expect(formatValue(2048, 'bytesPerSec')).toBe('2 KiB/s');
		expect(formatValue(18_047_664, 'bitsPerSec')).toBe('18 Mbit/s');
		expect(formatValue(32, 'celsius')).toBe('32 °C');
		expect(formatValue(27.5, 'celsius')).toBe('27.5 °C');
		expect(formatValue(0.4183, 'load')).toBe('0.42');
	});

	it('writes how long it has been up', () => {
		expect(formatUptime(274723.6)).toBe('3 d 4 h');
		expect(formatUptime(3700)).toBe('1 h 1 min');
		expect(formatUptime(90)).toBe('1 min');
		expect(formatUptime(null)).toBe('–');
	});

	it('finds the latest value', () => {
		expect(lastValue([1, 2, null, null])).toBe(2);
		expect(lastValue([null])).toBeNull();
	});

	it('knows the ranges and groups', () => {
		expect(isRange('DAY')).toBe(true);
		expect(isRange('day')).toBe(false);
		expect(isGroup('disks')).toBe(true);
		expect(isGroup('x')).toBe(false);
	});
});

describe('binary axis ticks', () => {
	it('steps in 1, 2, 4, 8 times a power of 1024', () => {
		const GiB = 1024 ** 3;
		expect(niceBinaryTicks(0, 80 * GiB).map((t) => t / GiB)).toEqual([0, 16, 32, 48, 64, 80]);
		expect(niceBinaryTicks(0, 7 * GiB, 4).map((t) => t / GiB)).toEqual([0, 2, 4, 6]);
		expect(niceBinaryTicks(0, 3000, 4)).toEqual([0, 1024, 2048]);
	});
});

describe('sparse series', () => {
	it('bridges short gaps between readings and leaves long ones', () => {
		expect(bridgeGaps([1, null, null, 4, null, null, null, null, 9], 3)).toEqual([1, 2, 3, 4, null, null, null, null, 9]);
		expect(bridgeGaps([null, 2, null, 4, null], 2)).toEqual([null, 2, 3, 4, null]);
		expect(bridgeGaps([1, 2, 3], 5)).toEqual([1, 2, 3]);
	});

	it('finds how often a series is sampled', () => {
		expect(sampleInterval([[0], [300], [600], [905], [1200]])).toBe(300);
		expect(sampleInterval([[5]])).toBeNull();
	});
});
