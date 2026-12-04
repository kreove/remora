import { describe, expect, it } from 'vitest';
import { looksLikeText, modeString, previewKind, baseName, checkName, describeType, isInside, joinPath, normalizePath, numberedName, parentPath, sortEntries, type FileEntry } from './files.ts';

describe('paths', () => {
	it('normalizes to an absolute path with no trailing slash', () => {
		expect(normalizePath('/')).toBe('/');
		expect(normalizePath('/minivault//media/')).toBe('/minivault/media');
	});

	it('refuses anything that could leave the root', () => {
		for (const p of ['minivault', '', '/a/../b', '/a/./b', '/..', '/a\\b', '/a\u0000b', '/a\nb']) expect(() => normalizePath(p)).toThrow();
		expect(() => normalizePath(5)).toThrow();
	});

	it('joins, splits and compares', () => {
		expect(joinPath('/', 'a')).toBe('/a');
		expect(joinPath('/a', 'b')).toBe('/a/b');
		expect(parentPath('/a/b')).toBe('/a');
		expect(parentPath('/a')).toBe('/');
		expect(baseName('/a/b.txt')).toBe('b.txt');
		expect(isInside('/a', '/a/b')).toBe(true);
		expect(isInside('/a', '/a')).toBe(true);
		expect(isInside('/a', '/ab')).toBe(false);
		expect(isInside('/', '/anything')).toBe(true);
	});
});

describe('names', () => {
	it('accepts ordinary names, with spaces and unicode inside', () => {
		for (const n of ['a.txt', 'My Photos', 'résumé 2026.pdf', '.hidden']) expect(checkName(n)).toBe(n);
	});

	it('refuses names that are paths, control characters, dots or Windows-hostile', () => {
		for (const n of ['', '.', '..', 'a/b', 'a\\b', 'a\u0000', 'a\nb', ' lead', 'trail ', 'dot.', 'x'.repeat(256)]) expect(() => checkName(n)).toThrow();
		expect(() => checkName(undefined)).toThrow();
	});

	it('numbers a name before its extension', () => {
		expect(numberedName('report.pdf', 2)).toBe('report (2).pdf');
		expect(numberedName('archive.tar.gz', 3)).toBe('archive.tar (3).gz');
		expect(numberedName('folder', 2)).toBe('folder (2)');
		expect(numberedName('.env', 2)).toBe('.env (2)');
	});
});

describe('display', () => {
	const e = (name: string, kind: FileEntry['kind'] = 'file', size: number | null = 1, modified = 0): FileEntry => ({ name, kind, size, modified, mode: 0o644, uid: 0, gid: 0 });

	it('names the type like Explorer', () => {
		expect(describeType(e('a.txt'))).toBe('TXT file');
		expect(describeType(e('Makefile'))).toBe('File');
		expect(describeType(e('x', 'dir'))).toBe('File folder');
		expect(describeType(e('l', 'link'))).toBe('Shortcut');
	});

	it('sorts folders first, numbers by value and ignoring case', () => {
		const list = [e('b.txt'), e('File10'), e('file2'), e('Zed', 'dir', null), e('alpha', 'dir', null)];
		expect(sortEntries(list, 'name', false).map((x) => x.name)).toEqual(['alpha', 'Zed', 'b.txt', 'file2', 'File10']);
		expect(sortEntries(list, 'name', true).map((x) => x.name)).toEqual(['Zed', 'alpha', 'File10', 'file2', 'b.txt']);
	});

	it('sorts by size and by modified date, name breaking ties', () => {
		const list = [e('a', 'file', 5, 30), e('b', 'file', 1, 20), e('c', 'file', 5, 10)];
		expect(sortEntries(list, 'size', false).map((x) => x.name)).toEqual(['b', 'a', 'c']);
		expect(sortEntries(list, 'modified', true).map((x) => x.name)).toEqual(['a', 'b', 'c']);
	});
});

describe('permissions', () => {
	it('writes mode bits like ls', () => {
		expect(modeString(0o755, 'dir')).toBe('drwxr-xr-x');
		expect(modeString(0o644, 'file')).toBe('-rw-r--r--');
		expect(modeString(0o777, 'link')).toBe('lrwxrwxrwx');
		expect(modeString(null, 'file')).toBe('–');
	});
});

describe('preview', () => {
	it('picks a kind from the name', () => {
		expect(previewKind('Holiday.JPG')).toBe('image');
		expect(previewKind('logo.svg')).toBe('image');
		expect(previewKind('a.pdf')).toBe('pdf');
		expect(previewKind('notes.md')).toBe('text');
		expect(previewKind('deploy.yaml')).toBe('text');
		expect(previewKind('.gitignore')).toBe('text');
		expect(previewKind('Makefile')).toBe('text');
		expect(previewKind('song.flac')).toBe('audio');
		expect(previewKind('clip.webm')).toBe('video');
		expect(previewKind('disk.iso')).toBe('unknown');
		expect(previewKind('movie.mkv')).toBe('unknown');
		expect(previewKind('noext')).toBe('unknown');
	});

	it('tells text from binary by looking at the bytes', () => {
		const enc = (s: string) => new TextEncoder().encode(s);
		expect(looksLikeText(enc('plain text\nwith lines\tand tabs'))).toBe(true);
		expect(looksLikeText(enc('ünï cödé ✓ and 日本語'))).toBe(true);
		expect(looksLikeText(new Uint8Array(0))).toBe(true);
		expect(looksLikeText(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 8, 0]))).toBe(false);
		expect(looksLikeText(Uint8Array.from({ length: 500 }, (_, i) => (i * 37) % 256))).toBe(false);
		// A multi-byte character cut in half at the end of the sample is not binary.
		expect(looksLikeText(enc('日本語日本語').subarray(0, 8))).toBe(true);
	});
});
