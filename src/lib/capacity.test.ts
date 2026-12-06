import { describe, expect, it } from 'vitest';
import { CAPACITY_CRITICAL, CAPACITY_WARN, capacityNotices, isDismissed, parseDismissed, poolUsage } from './capacity.ts';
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
		expect(n?.advice).toMatch(/Space page/);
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

describe('usable space in the notice', () => {
	it('says what is left for data when the pool reports it, not the raw free space', () => {
		const [n] = capacityNotices([{ ...pool('vault', 0.963, 63.7 * TIB), usable_left: 1.87 * TIB }]);
		expect(n?.text).toBe('Pool vault is 96% full. 1.87 TiB left for data.');
	});

	it('falls back to the raw free space when the usable figure is missing or unusable', () => {
		expect(capacityNotices([{ ...pool('a', 0.9), usable_left: null }])[0]?.text).toMatch(/1.00 TiB left\.$/);
		expect(capacityNotices([{ ...pool('a', 0.9), usable_left: 'x' }])[0]?.text).toMatch(/1.00 TiB left\.$/);
	});
});

describe('closing a notice', () => {
	it('keeps an amber notice closed while it stays amber, and a red one closed always', () => {
		expect(isDismissed({ pool: 'a', tone: 'warn' }, { a: 'warn' })).toBe(true);
		expect(isDismissed({ pool: 'a', tone: 'bad' }, { a: 'bad' })).toBe(true);
		expect(isDismissed({ pool: 'a', tone: 'warn' }, { a: 'bad' })).toBe(true);
	});

	it('brings it back when the pool turns red after being closed amber', () => {
		expect(isDismissed({ pool: 'a', tone: 'bad' }, { a: 'warn' })).toBe(false);
	});

	it('only affects the pool that was closed', () => {
		expect(isDismissed({ pool: 'b', tone: 'warn' }, { a: 'bad' })).toBe(false);
		expect(isDismissed({ pool: 'a', tone: 'warn' }, {})).toBe(false);
	});

	it('reads what was stored and ignores anything else', () => {
		expect(parseDismissed('{"a":"warn","b":"bad","c":"x","d":1}')).toEqual({ a: 'warn', b: 'bad' });
		expect(parseDismissed(null)).toEqual({});
		expect(parseDismissed('nope')).toEqual({});
		expect(parseDismissed('[1]')).toEqual({});
	});
});
