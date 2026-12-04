import { describe, expect, it } from 'vitest';
import { attachmentName, contentTypeFor, downloadHeaders, parseRange } from './file-http.ts';

describe('content types', () => {
	it('shows images, pdf, text, audio and video in the browser, and nothing that can run script', () => {
		expect(contentTypeFor('photo.JPG')).toEqual({ type: 'image/jpeg', inline: true, embed: true });
		expect(contentTypeFor('a.pdf').inline).toBe(true);
		for (const n of ['x.svg', 'page.html', 'x.htm', 'x.js', 'x.xml', 'x.exe', 'noext', '.hidden', 'x.SVG']) expect(contentTypeFor(n).inline).toBe(false);
		expect(contentTypeFor('x.svg').embed).toBe(true);
		for (const n of ['page.html', 'x.js', 'x.exe']) expect(contentTypeFor(n).embed).toBe(false);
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

describe('download headers', () => {
	const base = { name: 'a.png', size: 100, modified: Date.parse('2026-12-05T10:00:00Z'), inline: false, preview: false };

	it('sends an ordinary request as an opaque download', () => {
		const h = downloadHeaders(base);
		expect(h['content-type']).toBe('application/octet-stream');
		expect(h['content-disposition']).toMatch(/^attachment;/);
		expect(h['content-security-policy']).toContain('sandbox');
		expect(h['x-content-type-options']).toBe('nosniff');
		expect(h['content-length']).toBe('100');
	});

	it('opens safe types in the tab when asked, with a sandboxing policy', () => {
		const h = downloadHeaders({ ...base, inline: true });
		expect(h['content-type']).toBe('image/png');
		expect(h['content-disposition']).toMatch(/^inline;/);
		expect(h['content-security-policy']).toContain('sandbox');
	});

	it('shows a pdf in the tab with no sandbox, which would stop the browser from showing it', () => {
		const h = downloadHeaders({ ...base, name: 'a.pdf', inline: true });
		expect(h['content-type']).toBe('application/pdf');
		expect(h['content-disposition']).toMatch(/^inline;/);
		expect(h['content-security-policy']).toBeUndefined();
		expect(h['x-content-type-options']).toBe('nosniff');
	});

	it('embeds images, audio and video for the preview, but sends them as attachments so opening the address saves them', () => {
		for (const name of ['a.png', 'a.svg', 'a.mp3', 'a.mp4']) {
			const h = downloadHeaders({ ...base, name, preview: true });
			expect(h['content-type']).toMatch(/^(image|audio|video)\//);
			expect(h['content-disposition']).toMatch(/^attachment;/);
			expect(h['content-security-policy']).toContain('sandbox');
		}
		expect(downloadHeaders({ ...base, name: 'a.svg', preview: true })['content-type']).toBe('image/svg+xml');
	});

	it('never shows anything that can run script, whatever is asked', () => {
		for (const name of ['a.html', 'a.htm', 'a.js', 'a.xml', 'a.exe']) {
			for (const flags of [{ inline: true, preview: false }, { inline: false, preview: true }, { inline: true, preview: true }]) {
				const h = downloadHeaders({ ...base, name, ...flags });
				expect(h['content-type']).toBe('application/octet-stream');
				expect(h['content-disposition']).toMatch(/^attachment;/);
			}
		}
		// An svg is never opened in a tab, only embedded.
		expect(downloadHeaders({ ...base, name: 'a.svg', inline: true })['content-type']).toBe('application/octet-stream');
	});

	it('describes a byte range', () => {
		const h = downloadHeaders({ ...base, range: { start: 10, end: 19 } });
		expect(h['content-length']).toBe('10');
		expect(h['content-range']).toBe('bytes 10-19/100');
	});

	it('writes any file name safely', () => {
		expect(attachmentName("it's (1).png")).toBe("UTF-8''it%27s%20%281%29.png");
		expect(attachmentName('résumé.pdf')).toBe("UTF-8''r%C3%A9sum%C3%A9.pdf");
	});
});
