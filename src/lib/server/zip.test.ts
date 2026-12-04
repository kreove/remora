import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { readZip } from './testing/read-zip.ts';
import { archiveName, isCompressedName, zipStream, type ZipFile, type ZipOptions } from './zip.ts';

async function build(files: Array<Pick<ZipFile, 'name' | 'kind'> & { text?: string; mode?: number }>, options?: ZipOptions): Promise<Buffer> {
	async function* source(): AsyncGenerator<ZipFile> {
		for (const f of files) {
			yield { name: f.name, kind: f.kind, mtime: Date.parse('2026-12-04T10:20:30'), mode: f.mode ?? (f.kind === 'dir' ? 0o755 : 0o644), size: f.text?.length ?? 0, ...(f.kind === 'file' ? { open: () => Readable.from([Buffer.from(f.text ?? '')]) } : {}) };
		}
	}
	const chunks: Buffer[] = [];
	for await (const c of zipStream(source(), options)) chunks.push(c);
	return Buffer.concat(chunks);
}

const SAMPLE = [
	{ name: 'Top', kind: 'dir' as const },
	{ name: 'Top/a.txt', kind: 'file' as const, text: 'hello '.repeat(200), mode: 0o600 },
	{ name: 'Top/empty folder', kind: 'dir' as const },
	{ name: 'Top/sub/ünï cödé ✓.txt', kind: 'file' as const, text: 'unicode name' },
	{ name: 'Top/empty.txt', kind: 'file' as const, text: '' },
	{ name: 'Top/photo.jpg', kind: 'file' as const, text: 'not really a jpeg '.repeat(50) }
];

describe('zip writer', () => {
	it('writes an archive another reader can read back: names, contents, folders, modes', async () => {
		const zip = readZip(await build(SAMPLE));
		expect(zip.map((e) => e.name)).toEqual(['Top/', 'Top/a.txt', 'Top/empty folder/', 'Top/sub/ünï cödé ✓.txt', 'Top/empty.txt', 'Top/photo.jpg']);
		expect(zip.every((e) => e.crcOk)).toBe(true);
		expect(zip[1]!.data.toString()).toBe('hello '.repeat(200));
		expect(zip[1]!.mode & 0o777).toBe(0o600);
		expect(zip[3]!.data.toString()).toBe('unicode name');
		expect(zip[4]!.data.length).toBe(0);
		expect(zip[5]!.data.toString()).toBe('not really a jpeg '.repeat(50));
		expect(zip[0]!.dir && zip[2]!.dir).toBe(true);
	});

	it('compresses text but only wraps files that are already compressed', async () => {
		const text = await build([{ name: 'a.txt', kind: 'file', text: 'x'.repeat(10_000) }]);
		const jpg = await build([{ name: 'a.jpg', kind: 'file', text: 'x'.repeat(10_000) }]);
		expect(text.length).toBeLessThan(1000);
		expect(jpg.length).toBeGreaterThan(10_000);
		expect(readZip(jpg)[0]!.data.length).toBe(10_000);
	});

	it('uses ZIP64 for big files, big offsets and many entries, and still reads back', async () => {
		// Pretend 32-bit fields hold only 100, and 16-bit counts only 3, so small files take the ZIP64 paths.
		const zip = readZip(await build(SAMPLE, { max32: 100, max16: 3 }));
		expect(zip.map((e) => e.name)).toHaveLength(6);
		expect(zip.every((e) => e.crcOk)).toBe(true);
		expect(zip[1]!.data.toString()).toBe('hello '.repeat(200));
	});

	it('writes a valid empty archive', async () => {
		const buf = await build([]);
		expect(buf.length).toBe(22);
		expect(readZip(buf)).toEqual([]);
	});

	it('ends with the source error, not with a silently broken archive', async () => {
		async function* source(): AsyncGenerator<ZipFile> {
			yield {
				name: 'bad.txt',
				kind: 'file',
				mtime: 0,
				mode: 0o644,
				size: 10,
				open: () =>
					new Readable({
						read() {
							this.destroy(new Error('disk gone'));
						}
					})
			};
		}
		await expect(
			(async () => {
				for await (const _ of zipStream(source())) void _;
			})()
		).rejects.toThrow('disk gone');
	});
});

describe('archive names', () => {
	it('never leaves the archive or starts a path with a slash', () => {
		expect(archiveName('/a/../b/./c')).toBe('a/b/c');
		expect(archiveName('..')).toBe('');
		expect(archiveName('dir\\file')).toBe('dir_file');
	});

	it('knows already-compressed types', () => {
		for (const n of ['a.MP4', 'b.jpg', 'c.zip', 'd.iso']) expect(isCompressedName(n)).toBe(true);
		for (const n of ['a.txt', 'b.log', 'jpg', '.png']) expect(isCompressedName(n)).toBe(false);
	});
});
