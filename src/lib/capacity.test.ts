import { describe, expect, it } from 'vitest';
import { CAPACITY_CRITICAL, CAPACITY_WARN, capacityNotices, poolUsage } from './capacity.ts';
import { usageTone } from './status.ts';

const TIB = 1024 ** 4;
const pool = (name: string, used: number, size = 10 * TIB) => ({ name, size, allocated: used * size, free: size - used * size });

describe('capacityNotices', () => {
	it('says nothing below the warning level', () => {
		expect(capacityNotices([pool('a', 0.5), pool('b', 0.79)])).toEqual([]);
		expect(capacityNotices([])).toEqual([]);
	});

	it('warns from 80% and goes red from 90%', () => {
		const [a, b] = capacityNotices([pool('a', 0.8), pool('b', 0.9)]);
		expect(b).toMatchObject({ pool: 'a', tone: 'warn' });
		expect(a).toMatchObject({ pool: 'b', tone: 'bad' });
	});

	it('names the pool, rounds the percentage down and says what is left', () => {
		const [n] = capacityNotices([pool('vault', 0.964)]);
		expect(n?.text).toBe('Pool vault is 96% full. 368.6 GiB left.');
		expect(n?.advice).toMatch(/Snapshots/);
	});

	it('lists the fullest pool first', () => {
		expect(capacityNotices([pool('a', 0.82), pool('b', 0.95), pool('c', 0.5)]).map((n) => n.pool)).toEqual(['b', 'a']);
	});

	it('ignores pools with no usable figures instead of throwing', () => {
		expect(capacityNotices([{ name: 'x' }, { size: 10, allocated: 9 }, { name: 'y', size: 'nope' }])).toEqual([]);
	});

	it('leaves the free space out when it is unknown', () => {
		expect(capacityNotices([{ name: 'z', size: 100, allocated: 95 }])[0]?.text).toBe('Pool z is 95% full.');
	});

	it('uses the same levels as the bar on the overview', () => {
		expect(usageTone(CAPACITY_WARN)).toBe('warn');
		expect(usageTone(CAPACITY_CRITICAL)).toBe('bad');
		expect(usageTone(CAPACITY_WARN - 0.001)).toBe('');
	});
});

describe('poolUsage', () => {
	it('is the allocated fraction, and 0 without a size', () => {
		expect(poolUsage({ size: 200, allocated: 50 })).toBe(0.25);
		expect(poolUsage({ size: 0, allocated: 50 })).toBe(0);
		expect(poolUsage({})).toBe(0);
	});
});
