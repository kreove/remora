import { describe, expect, it } from 'vitest';
import { isDatasetComponent, isProtectedDataset, parseSize, sizeText } from './datasets.ts';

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
