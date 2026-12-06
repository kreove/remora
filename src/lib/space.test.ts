import { describe, expect, it } from 'vitest';
import { changeOver, describeDays, forecast, type SpaceSample } from './space.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 7);
const TIB = 1024 ** 4;

const line = (days: number, perDay: number, start = 50 * TIB, every = 0.25) =>
	Array.from({ length: Math.floor(days / every) + 1 }, (_, i) => ({ t: NOW - (days - i * every) * DAY, value: start + i * every * perDay }));

describe('forecast', () => {
	it('says too little with fewer than three points or under two days', () => {
		expect(forecast([], 60 * TIB, NOW).state).toBe('too-little');
		expect(forecast(line(1, TIB), 60 * TIB, NOW).state).toBe('too-little');
		expect(forecast(line(1.5, TIB, 50 * TIB, 0.75), 60 * TIB, NOW).state).toBe('too-little');
	});

	it('finds the rate and the day the usable space runs out', () => {
		const f = forecast(line(10, 0.1 * TIB), 60 * TIB, NOW);
		expect(f.state).toBe('ok');
		expect(f.perDay!).toBeCloseTo(0.1 * TIB, -6);
		// latest point is 51 TiB, 9 TiB left at 0.1 TiB a day
		expect(f.daysLeft!).toBeCloseTo(90, 0);
		expect(f.fullAt!).toBeCloseTo(NOW + 90 * DAY, -7);
		expect(f.days).toBe(10);
	});

	it('calls tiny growth flat and negative growth shrinking', () => {
		expect(forecast(line(10, 1024), 60 * TIB, NOW).state).toBe('flat');
		const down = forecast(line(10, -0.1 * TIB), 60 * TIB, NOW);
		expect(down.state).toBe('shrinking');
		expect(down.daysLeft).toBeNull();
	});

	it('only looks at the last 30 days', () => {
		// 60 days old data that grew fast, then 30 flat days
		const old = line(60, 0.5 * TIB, 20 * TIB, 1).filter((p) => p.t < NOW - 31 * DAY);
		const recent = line(30, 0, 50 * TIB);
		expect(forecast([...old, ...recent], 60 * TIB, NOW).state).toBe('flat');
	});

	it('is already full when used has reached the total', () => {
		const f = forecast(line(10, 0.1 * TIB, 59.5 * TIB), 60 * TIB, NOW);
		expect(f.state).toBe('ok');
		expect(f.daysLeft).toBe(0);
	});
});

describe('changeOver', () => {
	const sample = (daysAgo: number, v: number | undefined): SpaceSample => ({ t: NOW - daysAgo * DAY, pools: {}, datasets: v === undefined ? {} : { a: v } });

	it('compares with the first sample inside the window', () => {
		const samples = [sample(40, 1), sample(29.9, 10), sample(7.1, 40), sample(6.9, 50), sample(0.5, 60)];
		// 40 days back is too old for a 30 day window, so the first sample inside it (29.9 days) is used
		expect(changeOver(samples, (s) => s.datasets.a, 70, 30, NOW)).toBe(60);
		// 7.1 days back is the newest at or before the 7 day mark
		expect(changeOver(samples, (s) => s.datasets.a, 70, 7, NOW)).toBe(30);
	});

	it('is null when the history does not reach back far enough', () => {
		const samples = [sample(3, 10), sample(1, 20)];
		expect(changeOver(samples, (s) => s.datasets.a, 30, 7, NOW)).toBeNull();
		expect(changeOver([], (s) => s.datasets.a, 30, 7, NOW)).toBeNull();
	});

	it('counts a dataset that did not exist then as growing from zero', () => {
		const samples = [sample(8, undefined), sample(0.1, 5)];
		expect(changeOver(samples, (s) => s.datasets.a, 5, 7, NOW)).toBe(5);
	});
});

describe('describeDays', () => {
	it('puts a time left in words', () => {
		expect(describeDays(0.4)).toBe('less than a day');
		expect(describeDays(1)).toBe('1 day');
		expect(describeDays(9.6)).toBe('10 days');
		expect(describeDays(30)).toBe('about 4 weeks');
		expect(describeDays(90)).toBe('about 3 months');
		expect(describeDays(500)).toBe('about 16 months');
		expect(describeDays(1000)).toBe('about 2.7 years');
		expect(describeDays(4000)).toBe('more than 5 years');
	});
});
