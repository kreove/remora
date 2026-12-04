import { describe, expect, it } from 'vitest';
import { contentTypeFor, parseRange } from './file-http.ts';

describe('content types', () => {
	it('shows images, pdf, text, audio and video in the browser, and nothing that can run script', () => {
		expect(contentTypeFor('photo.JPG')).toEqual({ type: 'image/jpeg', inline: true });
		expect(contentTypeFor('a.pdf').inline).toBe(true);
		for (const n of ['x.svg', 'page.html', 'x.htm', 'x.js', 'x.xml', 'x.exe', 'noext', '.hidden', 'x.SVG']) expect(contentTypeFor(n).inline).toBe(false);
	});
});

describe('byte ranges', () => {
	it('reads start-end, open-ended and suffix ranges', () => {
		expect(parseRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
		expect(parseRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
		expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
		expect(parseRange('bytes=50-500', 100)).toEqual({ start: 50, end: 99 });
	});

	it('sends everything when there is no usable range, and refuses one past the end', () => {
		expect(parseRange(null, 100)).toBeNull();
		expect(parseRange('items=0-5', 100)).toBeNull();
		expect(parseRange('bytes=0-1,5-6', 100)).toBeNull();
		expect(parseRange('bytes=100-', 100)).toBe('unsatisfiable');
		expect(parseRange('bytes=5-2', 100)).toBe('unsatisfiable');
		expect(parseRange('bytes=0-0', 0)).toBe('unsatisfiable');
	});
});
