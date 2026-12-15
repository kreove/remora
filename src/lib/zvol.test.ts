import { describe, expect, it } from 'vitest';
import { joinVolumeSize, splitVolumeSize, zvolFitProblem, zvolSizeProblem } from './zvol.ts';

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;
const text = (b: number) => `${b / GiB} GiB`;

describe('volume sizes', () => {
	it('says a size in the largest unit that is exact', () => {
		expect(splitVolumeSize(700 * MiB)).toEqual({ amount: '700', unit: 'MiB' });
		expect(splitVolumeSize(3 * GiB)).toEqual({ amount: '3', unit: 'GiB' });
		expect(splitVolumeSize(2 * 1024 * GiB)).toEqual({ amount: '2', unit: 'TiB' });
		expect(splitVolumeSize(1536 * MiB)).toEqual({ amount: '1536', unit: 'MiB' });
		expect(splitVolumeSize(null)).toEqual({ amount: '', unit: 'GiB' });
	});

	it('reads what the form holds, and refuses what it cannot', () => {
		expect(joinVolumeSize('700', 'MiB')).toBe(700 * MiB);
		expect(joinVolumeSize('1,5', 'GiB')).toBe(1.5 * GiB);
		expect(joinVolumeSize('2', 'TiB')).toBe(2 * 1024 * GiB);
		expect(joinVolumeSize('', 'GiB')).toBeNull();
		expect(joinVolumeSize('ten', 'GiB')).toBeUndefined();
		expect(joinVolumeSize('-1', 'GiB')).toBeUndefined();
	});

	it('wants at least 16 MiB, a whole number of MiB, and a multiple of the block size', () => {
		expect(zvolSizeProblem(16 * MiB)).toBeNull();
		expect(zvolSizeProblem(15 * MiB)).toMatch(/at least 16 MiB/);
		expect(zvolSizeProblem(16 * MiB + 1)).toMatch(/whole number of MiB/);
		expect(zvolSizeProblem(0.5 * GiB)).toBeNull();
		expect(zvolSizeProblem(20 * MiB, 3 * MiB)).toMatch(/multiple of the block size/);
		expect(zvolSizeProblem(Number.NaN)).toMatch(/must be a number/);
	});

	it('keeps a volume inside what TrueNAS accepts', () => {
		expect(zvolFitProblem(GiB, null, false, text)).toBeNull();
		expect(zvolFitProblem(6 * GiB, 5 * GiB, false, text)).toMatch(/full-size volume needs 6 GiB.*thin/);
		expect(zvolFitProblem(4.5 * GiB, 5 * GiB, true, text)).toMatch(/under 80%/);
		expect(zvolFitProblem(4 * GiB, 5 * GiB, true, text)).toBeNull();
	});
});
