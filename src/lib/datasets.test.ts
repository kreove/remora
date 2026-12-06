import { describe, expect, it } from 'vitest';
import { alertPairProblem, isDatasetComponent, isProtectedDataset, joinSize, parseAlertPercent, parseSize, sizeText, splitSize } from './datasets.ts';

describe('sizes', () => {
	it('reads binary sizes, with or without a space or "iB"', () => {
		expect(parseSize('750 GiB')).toBe(805306368000);
		expect(parseSize('750g')).toBe(805306368000);
		expect(parseSize('1.5T')).toBe(1.5 * 1024 ** 4);
		expect(parseSize('500 MB')).toBe(500 * 1024 ** 2);
		expect(parseSize('1073741824')).toBe(1073741824);
	});

	it('treats empty, 0 and "none" as no limit, and nonsense as unreadable', () => {
		for (const s of ['', '  ', '0', 'none']) expect(parseSize(s)).toBeNull();
		for (const s of ['lots', '-5G', '1.2.3G', '5 XB', 'GiB']) expect(parseSize(s)).toBeUndefined();
	});

	it('writes a size back the way it was read', () => {
		expect(sizeText(805306368000)).toBe('750 GiB');
		expect(sizeText(1073741824)).toBe('1 GiB');
		expect(sizeText(1500)).toBe('1500 B');
		expect(sizeText(null)).toBe('');
		expect(parseSize(sizeText(1610612736))).toBe(1610612736);
	});
});

describe('size fields with a unit', () => {
	it('shows a whole number of TiB as TiB, anything else in GiB', () => {
		expect(splitSize(null)).toEqual({ amount: '', unit: 'GiB' });
		expect(splitSize(805306368000)).toEqual({ amount: '750', unit: 'GiB' });
		expect(splitSize(1024 ** 4)).toEqual({ amount: '1', unit: 'TiB' });
		expect(splitSize(8 * 1024 ** 4)).toEqual({ amount: '8', unit: 'TiB' });
		expect(splitSize(1.5 * 1024 ** 4)).toEqual({ amount: '1536', unit: 'GiB' });
		expect(splitSize(1610612736)).toEqual({ amount: '1.5', unit: 'GiB' });
		expect(splitSize(536870912)).toEqual({ amount: '0.5', unit: 'GiB' });
	});

	it('turns an amount and a unit into bytes; empty is none, junk is unreadable', () => {
		expect(joinSize('750', 'GiB')).toBe(805306368000);
		expect(joinSize('1.5', 'TiB')).toBe(1.5 * 1024 ** 4);
		expect(joinSize('1,5', 'GiB')).toBe(1610612736);
		expect(joinSize(' 2 ', 'TiB')).toBe(2 * 1024 ** 4);
		for (const s of ['', '  ', '0']) expect(joinSize(s, 'GiB')).toBeNull();
		for (const s of ['lots', '-5', '1.2.3', '5 GiB', '1e3']) expect(joinSize(s, 'GiB')).toBeUndefined();
	});

	it('gives back what was shown', () => {
		for (const bytes of [805306368000, 1024 ** 4, 1610612736, 3 * 1024 ** 4, 1073741824]) {
			const { amount, unit } = splitSize(bytes);
			expect(joinSize(amount, unit)).toBe(bytes);
		}
	});
});

describe('quota alert levels', () => {
	it('accepts whole percentages and INHERIT only', () => {
		expect(parseAlertPercent(0)).toBe(0);
		expect(parseAlertPercent(100)).toBe(100);
		expect(parseAlertPercent('INHERIT')).toBe('INHERIT');
		for (const v of [-1, 101, 1.5, '80', null, undefined, NaN]) expect(parseAlertPercent(v)).toBeUndefined();
	});

	it('wants the warning below the critical level when both are known', () => {
		expect(alertPairProblem(80, 95)).toBeNull();
		expect(alertPairProblem(95, 95)).toMatch(/lower/);
		expect(alertPairProblem(96, 95)).toMatch(/lower/);
		expect(alertPairProblem(null, 95)).toBeNull();
		expect(alertPairProblem(80, null)).toBeNull();
	});
});

describe('names', () => {
	it('leaves system datasets alone', () => {
		for (const n of ['.system', 'vault/.system/cores', 'vault/ix-applications', 'vault/ix-apps/x']) expect(isProtectedDataset(n)).toBe(true);
		for (const n of ['vault', 'minivault/remora-scratch', 'vault/media']) expect(isProtectedDataset(n)).toBe(false);
	});

	it('accepts one safe name component', () => {
		expect(isDatasetComponent('new-data_1.x:y')).toBe(true);
		for (const n of ['', 'a/b', 'has space', '-lead', 'a@b', 'x'.repeat(129)]) expect(isDatasetComponent(n)).toBe(false);
	});
});
