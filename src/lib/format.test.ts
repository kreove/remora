import { describe, expect, it } from 'vitest';
import { alertMessage, formatBytes, plainText, toEpochMs } from './format.ts';

describe('format', () => {
	it('prefers the formatted alert message over the %-template text', () => {
		expect(
			alertMessage({
				text: '%(name)s exceeded on dataset %(dataset)s.',
				formatted: 'Quota exceeded on dataset tank/a.'
			})
		).toBe('Quota exceeded on dataset tank/a.');
		expect(alertMessage({ text: 'Plain', formatted: null })).toBe('Plain');
	});

	it('reduces HTML to text without interpreting it', () => {
		expect(plainText('See <a href="x">the docs</a>.<br>Done &amp; dusted')).toBe('See the docs.\nDone & dusted');
		expect(plainText('<img src=x onerror=alert(1)>&lt;b&gt;')).toBe('<b>');
	});

	it('reads middleware dates in all encodings', () => {
		expect(toEpochMs({ $date: 1796250502000 })).toBe(1796250502000);
		expect(toEpochMs('2026-12-03T00:00:00Z')).toBe(Date.parse('2026-12-03T00:00:00Z'));
		expect(toEpochMs(null)).toBeNull();
	});

	it('formats bytes with binary units', () => {
		expect(formatBytes(1536)).toBe('1.50 KiB');
		expect(formatBytes(62.5 * 1024 ** 4)).toBe('62.5 TiB');
		expect(formatBytes(null)).toBe('–');
	});
});
