import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkWritable, type WritableRule } from '../writable.ts';
import { FileError, FileStore, friendlyError } from './files.ts';
import { readZip } from './testing/read-zip.ts';

let dir: string;
let outside: string;
let store: FileStore;

// Directory links without admin rights on Windows (junctions); plain symlinks elsewhere.
const link = (target: string, at: string) => symlink(target, at, process.platform === 'win32' ? 'junction' : 'dir');
const put = async (rel: string, text = 'x') => {
	await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
	await writeFile(path.join(dir, rel), text);
};
const names = async (rel = '') => (await readdir(path.join(dir, rel))).sort();
const fails = async (p: Promise<unknown>, status: number, message?: RegExp) => {
	const err = await p.then(() => null, (e: unknown) => e);
	expect(err).toBeInstanceOf(FileError);
	expect((err as FileError).status).toBe(status);
	if (message) expect((err as FileError).message).toMatch(message);
	return err as FileError;
};

beforeEach(async () => {
	const base = await mkdtemp(path.join(tmpdir(), 'remora-files-'));
	dir = path.join(base, 'root');
	outside = path.join(base, 'outside');
	await mkdir(path.join(dir, 'pool', 'media'), { recursive: true });
	await mkdir(outside);
	await writeFile(path.join(outside, 'secret.txt'), 'secret');
	store = await FileStore.open(dir);
});

afterEach(async () => {
	await rm(path.dirname(dir), { recursive: true, force: true });
});

describe('listing', () => {
	it('lists names, kinds, sizes and dates', async () => {
		await put('pool/media/a.txt', 'hello');
		await mkdir(path.join(dir, 'pool/media/sub'));
		const l = await store.list('/pool/media');
		expect(l.path).toBe('/pool/media');
		expect(l.truncated).toBe(false);
		const byName = Object.fromEntries(l.entries.map((e) => [e.name, e]));
		expect(byName['a.txt']).toMatchObject({ kind: 'file', size: 5 });
		expect(byName['sub']).toMatchObject({ kind: 'dir', size: null });
		expect(typeof byName['a.txt']!.modified).toBe('number');
	});

	it('lists the root, and says when a folder does not exist or is a file', async () => {
		expect((await store.list('/')).entries.map((e) => e.name)).toEqual(['pool']);
		await fails(store.list('/nope'), 404, /does not exist/);
		await put('pool/f.txt');
		await fails(store.list('/pool/f.txt'), 400, /not a folder/);
	});

	it('refuses paths that try to leave the root', async () => {
		await fails(store.list('/../outside'), 400);
		await fails(store.mkdir('/pool', '../x'), 400);
	});

	it('shows a symlink as a shortcut and never enters one that leaves the root', async () => {
		await link(outside, path.join(dir, 'pool', 'escape'));
		const l = await store.list('/pool');
		expect(l.entries.find((e) => e.name === 'escape')).toMatchObject({ kind: 'link', target: outside });
		await fails(store.list('/pool/escape'), 403, /leaves the files root/);
		await fails(store.download('/pool/escape/secret.txt'), 403);
	});
});

describe('changing', () => {
	it('makes a folder, and refuses one that exists', async () => {
		expect(await store.mkdir('/pool/media', 'new')).toBe('/pool/media/new');
		await fails(store.mkdir('/pool/media', 'new'), 409, /already exists/);
		await fails(store.mkdir('/pool/media', 'a/b'), 400);
	});

	it('renames within the folder and refuses a taken name', async () => {
		await put('pool/a.txt', 'A');
		await put('pool/b.txt', 'B');
		expect(await store.rename('/pool/a.txt', 'c.txt')).toBe('/pool/c.txt');
		expect(await names('pool')).toEqual(['b.txt', 'c.txt', 'media']);
		await fails(store.rename('/pool/c.txt', 'b.txt'), 409, /already exists/);
		expect(await readFile(path.join(dir, 'pool/b.txt'), 'utf8')).toBe('B');
		await fails(store.rename('/pool/c.txt', '../x'), 400);
	});

	it('leaves the root and the pools alone', async () => {
		await fails(store.rename('/pool', 'x'), 400, /pool/);
		await fails(store.remove(['/pool']), 400, /pool/);
		await fails(store.move(['/pool'], '/pool/media'), 400, /pool/);
		await fails(store.remove(['/']), 400, /root/);
		expect(await names()).toEqual(['pool']);
	});

	it('moves items to another folder, and refuses to overwrite', async () => {
		await put('pool/a.txt', 'A');
		await put('pool/media/a.txt', 'OTHER');
		await put('pool/b.txt', 'B');
		const err = await fails(store.move(['/pool/a.txt', '/pool/b.txt'], '/pool/media'), 409, /already exists/);
		expect(err.conflicts).toEqual(['a.txt']);
		// Nothing moved, not even b.txt, which had no conflict.
		expect(await names('pool')).toEqual(['a.txt', 'b.txt', 'media']);
		expect(await store.move(['/pool/b.txt'], '/pool/media')).toBe(1);
		expect(await names('pool/media')).toEqual(['a.txt', 'b.txt']);
	});

	it('moves with numbering when asked, and treats the same folder as nothing to do', async () => {
		await put('pool/a.txt', 'A');
		await put('pool/media/a.txt', 'OTHER');
		await store.move(['/pool/a.txt'], '/pool/media', 'rename');
		expect(await names('pool/media')).toEqual(['a (2).txt'.replace('a (2)', 'a (2)'), 'a.txt'].sort());
		await put('pool/c.txt');
		expect(await store.move(['/pool/c.txt'], '/pool')).toBe(0);
		expect(await names('pool')).toContain('c.txt');
	});

	it('will not move a folder into itself', async () => {
		await mkdir(path.join(dir, 'pool/media/inner'));
		await fails(store.move(['/pool/media'], '/pool/media/inner'), 400, /into itself/);
		await fails(store.copy(['/pool/media'], '/pool/media/inner'), 400, /into itself/);
	});

	it('copies files and whole folders, numbering a name that exists', async () => {
		await put('pool/media/a.txt', 'A');
		await put('pool/media/deep/b.txt', 'B');
		await store.copy(['/pool/media'], '/pool');
		expect(await names('pool')).toEqual(['media', 'media (2)']);
		expect(await readFile(path.join(dir, 'pool/media (2)/deep/b.txt'), 'utf8')).toBe('B');
		expect(await readFile(path.join(dir, 'pool/media/deep/b.txt'), 'utf8')).toBe('B');
		await fails(store.copy(['/pool/media'], '/pool', 'fail'), 409, /already exists/);
	});

	it('deletes files and folders, and says when something is gone', async () => {
		await put('pool/media/a.txt');
		await put('pool/media/deep/b.txt');
		await put('pool/x.txt');
		expect(await store.remove(['/pool/media', '/pool/x.txt'])).toBe(2);
		expect(await names('pool')).toEqual([]);
		await fails(store.remove(['/pool/x.txt']), 404);
	});

	it('deletes a shortcut, not what it points to', async () => {
		await link(outside, path.join(dir, 'pool', 'escape'));
		await store.remove(['/pool/escape']);
		expect(await names('pool')).toEqual(['media']);
		expect((await stat(path.join(outside, 'secret.txt'))).isFile()).toBe(true);
	});

	it('deletes nothing when one of the items is refused', async () => {
		await put('pool/a.txt');
		await fails(store.remove(['/pool/a.txt', '/pool/missing']), 404);
		expect(await names('pool')).toContain('a.txt');
	});
});

describe('mounted datasets', () => {
	// A folder named "mounted" counts as another filesystem, like a dataset mounted below a share.
	let mounted: FileStore;
	beforeEach(async () => {
		mounted = await FileStore.open(dir, { deviceOf: (p, s) => (path.basename(p) === 'mounted' ? 99 : s.dev) });
		await put('pool/media/a.txt');
		await put('pool/media/mounted/precious.txt', 'keep');
	});

	it('will not delete a folder that contains another dataset', async () => {
		await fails(mounted.remove(['/pool/media']), 409, /contains another dataset \(\/pool\/media\/mounted\)/);
		expect(await readFile(path.join(dir, 'pool/media/mounted/precious.txt'), 'utf8')).toBe('keep');
		expect(await names('pool/media')).toEqual(['a.txt', 'mounted']);
	});

	it('will not delete anything in a batch when one item contains another dataset', async () => {
		await put('pool/b.txt');
		await fails(mounted.remove(['/pool/b.txt', '/pool/media']), 409, /another dataset/);
		expect(await names('pool')).toContain('b.txt');
	});

	it('still deletes a file inside the other dataset when it is named on its own', async () => {
		expect(await mounted.remove(['/pool/media/mounted/precious.txt'])).toBe(1);
	});

	it('will not move a folder that contains another dataset', async () => {
		await mkdir(path.join(dir, 'pool/target'));
		await fails(mounted.move(['/pool/media'], '/pool/target'), 409, /another dataset/);
		expect(await names('pool')).toContain('media');
	});
});

describe('mounts only', () => {
	// Folders named "mnt" (and everything in them) count as a mounted dataset; the rest is the container's own disk.
	let m: FileStore;
	beforeEach(async () => {
		m = await FileStore.open(dir, { mountsOnly: true, deviceOf: (p, s) => (p.split(path.sep).includes('mnt') ? 77 : s.dev) });
		await put('pool/mnt/keep.txt', 'keep');
		await mkdir(path.join(dir, 'pool/mnt/sub'));
	});

	it('writes nothing to folders that are not mounted datasets', async () => {
		await fails(m.mkdir('/pool', 'x'), 403, /not a mounted dataset/);
		await fails(m.mkdir('/', 'x'), 403, /top level/);
		await fails(m.upload('/pool', 'x.txt', Readable.from(['x'])), 403, /not a mounted dataset/);
		await fails(m.move(['/pool/mnt/keep.txt'], '/pool'), 403, /not a mounted dataset/);
		await fails(m.copy(['/pool/mnt/keep.txt'], '/pool'), 403, /not a mounted dataset/);
		expect(await names('pool')).toEqual(['media', 'mnt']);
	});

	it('still works inside a mounted dataset', async () => {
		expect(await m.mkdir('/pool/mnt', 'new')).toBe('/pool/mnt/new');
		expect((await m.upload('/pool/mnt', 'up.txt', Readable.from(['x']))).name).toBe('up.txt');
		expect(await m.rename('/pool/mnt/keep.txt', 'kept.txt')).toBe('/pool/mnt/kept.txt');
		expect(await m.move(['/pool/mnt/kept.txt'], '/pool/mnt/sub')).toBe(1);
		expect(await m.copy(['/pool/mnt/up.txt'], '/pool/mnt/sub')).toBe(1);
		expect(await m.remove(['/pool/mnt/sub/kept.txt'])).toBe(1);
	});

	it('never renames, moves or deletes the folder of a mounted dataset itself', async () => {
		await fails(m.remove(['/pool/mnt']), 400, /mounted dataset/);
		await fails(m.rename('/pool/mnt', 'other'), 400, /mounted dataset/);
		// Into another mounted dataset (media counts as one here), so only the mount point itself is the problem.
		const both = await FileStore.open(dir, { mountsOnly: true, deviceOf: (p, s) => (p.split(path.sep).some((x) => x === 'mnt' || x === 'media') ? 77 : s.dev) });
		await fails(both.move(['/pool/mnt'], '/pool/media'), 400, /mounted dataset/);
		expect(await readFile(path.join(dir, 'pool/mnt/keep.txt'), 'utf8')).toBe('keep');
	});

	it('is not applied to a store without mountsOnly (a plain folder, as in development)', async () => {
		const plain = await FileStore.open(dir, { deviceOf: (p, s) => (p.split(path.sep).includes('mnt') ? 77 : s.dev) });
		expect(await plain.mkdir('/pool', 'ok')).toBe('/pool/ok');
	});
});

describe('zip download', () => {
	const collect = async (s: Readable) => {
		const chunks: Buffer[] = [];
		for await (const c of s) chunks.push(c as Buffer);
		return Buffer.concat(chunks);
	};

	beforeEach(async () => {
		await put('pool/media/Holiday/a.txt', 'A');
		await put('pool/media/Holiday/day 1/b.txt', 'B');
		await mkdir(path.join(dir, 'pool/media/Holiday/empty'));
		await put('pool/media/single.txt', 'S');
		await put('pool/media/other.txt', 'O');
	});

	it('zips a folder with everything in it, empty folders too, under the folder name', async () => {
		const { filename, stream } = await store.archive('/pool/media', ['Holiday']);
		expect(filename).toBe('Holiday.zip');
		const zip = readZip(await collect(stream));
		expect(zip.map((e) => e.name).sort()).toEqual(['Holiday/', 'Holiday/a.txt', 'Holiday/day 1/', 'Holiday/day 1/b.txt', 'Holiday/empty/']);
		expect(zip.find((e) => e.name === 'Holiday/day 1/b.txt')!.data.toString()).toBe('B');
		expect(zip.every((e) => e.crcOk)).toBe(true);
	});

	it('zips a selection of files and folders, named after the folder they are in', async () => {
		const { filename, stream } = await store.archive('/pool/media', ['single.txt', 'Holiday']);
		expect(filename).toBe('media.zip');
		const names = readZip(await collect(stream)).map((e) => e.name);
		expect(names).toContain('single.txt');
		expect(names).toContain('Holiday/a.txt');
		expect(names).not.toContain('other.txt');
	});

	it('leaves out shortcuts and says so in a note, without following them', async () => {
		await link(outside, path.join(dir, 'pool/media/Holiday/escape'));
		const zip = readZip(await collect((await store.archive('/pool/media', ['Holiday'])).stream));
		const names = zip.map((e) => e.name);
		expect(names.some((n) => n.includes('secret'))).toBe(false);
		expect(names).toContain('REMORA-NOTES.txt');
		expect(zip.find((e) => e.name === 'REMORA-NOTES.txt')!.data.toString()).toContain('Holiday/escape (shortcut)');
	});

	it('stops at the entry limit and says so', async () => {
		const zip = readZip(await collect((await store.archive('/pool/media', ['Holiday'], { maxEntries: 2 })).stream));
		expect(zip.filter((e) => e.name !== 'REMORA-NOTES.txt')).toHaveLength(2);
		expect(zip.find((e) => e.name === 'REMORA-NOTES.txt')!.data.toString()).toContain('stopped after 2 items');
	});

	it('refuses wrong names and missing folders before any data is sent', async () => {
		await fails(store.archive('/pool/media', ['nope']), 404, /\/pool\/media\/nope does not exist/);
		await fails(store.archive('/pool/media', ['../x']), 400);
		await fails(store.archive('/pool/media', ['a/b']), 400);
		await fails(store.archive('/pool/media', []), 400);
		await fails(store.archive('/nope', ['x']), 404);
		await fails(store.archive('/pool/media', ['Holiday\\x']), 400);
	});

	it('does not leave the files root through a shortcut folder', async () => {
		await link(outside, path.join(dir, 'pool/media/escape'));
		await fails(store.archive('/pool/media/escape', ['secret.txt']), 403);
	});
});

describe('upload and download', () => {
	it('writes a file under its own name, and leaves no temporary file', async () => {
		const r = await store.upload('/pool/media', 'new.txt', Readable.from([Buffer.from('hel'), Buffer.from('lo')]));
		expect(r).toEqual({ name: 'new.txt', size: 5 });
		expect(await names('pool/media')).toEqual(['new.txt']);
		expect(await readFile(path.join(dir, 'pool/media/new.txt'), 'utf8')).toBe('hello');
	});

	it('refuses a name that exists, or numbers it when asked', async () => {
		await put('pool/media/a.txt', 'OLD');
		await fails(store.upload('/pool/media', 'a.txt', Readable.from(['NEW'])), 409, /already exists/);
		expect(await readFile(path.join(dir, 'pool/media/a.txt'), 'utf8')).toBe('OLD');
		expect(await names('pool/media')).toEqual(['a.txt']);
		const r = await store.upload('/pool/media', 'a.txt', Readable.from(['NEW']), 'rename');
		expect(r.name).toBe('a (2).txt');
		expect(await names('pool/media')).toEqual(['a (2).txt', 'a.txt']);
	});

	it('leaves nothing behind when the upload fails halfway', async () => {
		async function* broken() {
			yield Buffer.from('partial');
			throw new Error('connection lost');
		}
		await store.upload('/pool/media', 'big.bin', Readable.from(broken())).then(() => null, () => null);
		expect(await names('pool/media')).toEqual([]);
	});

	it('refuses bad names and missing folders', async () => {
		await fails(store.upload('/pool/media', '../x', Readable.from(['x'])), 400);
		await fails(store.upload('/nope', 'x', Readable.from(['x'])), 404);
	});

	it('sends a file, or a byte range of it', async () => {
		await put('pool/media/a.txt', '0123456789');
		const f = await store.download('/pool/media/a.txt');
		expect(f).toMatchObject({ name: 'a.txt', size: 10 });
		const read = async (s: Readable) => {
			let out = '';
			for await (const c of s) out += c;
			return out;
		};
		expect(await read(f.open())).toBe('0123456789');
		expect(await read(f.open({ start: 2, end: 4 }))).toBe('234');
	});

	it('does not send a folder or a shortcut', async () => {
		await fails(store.download('/pool/media'), 400, /not a file/);
		await link(outside, path.join(dir, 'pool', 'escape'));
		await fails(store.download('/pool/escape'), 400, /shortcut/);
		await fails(store.download('/pool/nope.txt'), 404);
	});
});

describe('friendly errors', () => {
	it('explains a permission problem in terms of the one user Remora runs as, for reads and writes alike', () => {
		const err = friendlyError(Object.assign(new Error('EACCES'), { code: 'EACCES' }), '/vault/object-storage/minio');
		expect(err.status).toBe(403);
		expect(err.message).toMatch(/uid 1000/);
		expect(err.message).not.toMatch(/writable/);
	});

	it('says a read-only mount is read-only', () => {
		expect(friendlyError(Object.assign(new Error('x'), { code: 'EROFS' }), '/vault/media').message).toMatch(/read-only mount/);
	});
});

describe('isMountPoint', () => {
	it('is true for a folder on another filesystem than its parent, false for a plain folder, null for none', async () => {
		const s = await FileStore.open(dir, { deviceOf: (p, st) => (path.basename(p) === 'mounted' ? 99 : st.dev) });
		await mkdir(path.join(dir, 'pool/mounted'), { recursive: true });
		await mkdir(path.join(dir, 'pool/plain'));
		await put('pool/file.txt');
		expect(await s.isMountPoint('/pool/mounted')).toBe(true);
		expect(await s.isMountPoint('/pool/plain')).toBe(false);
		expect(await s.isMountPoint('/pool/file.txt')).toBe(false);
		expect(await s.isMountPoint('/pool/missing')).toBeNull();
		expect(await s.isMountPoint('/')).toBe(false);
	});

	it('refuses a path that leaves the root', async () => {
		const s = await FileStore.open(dir);
		await expect(s.isMountPoint('/../outside')).rejects.toThrow();
	});
});

describe('write policy', () => {
	// pool/mnt and pool/media are datasets of their own, pool/mnt/child is a dataset inside mnt.
	const deviceOf = (p: string, s: { dev: number }) => (p.split(path.sep).includes('child') ? 99 : p.split(path.sep).includes('mnt') ? 77 : p.split(path.sep).includes('media') ? 88 : s.dev);
	let rules: WritableRule[];
	let w: FileStore;

	beforeEach(async () => {
		rules = [{ dataset: 'pool/mnt', children: false }];
		w = await FileStore.open(dir, { deviceOf, writePolicy: (rel) => checkWritable(rules, rel, (r) => w.isMountPoint(r)) });
		await put('pool/mnt/keep.txt', 'keep');
		await put('pool/mnt/plain/inner.txt', 'inner');
		await put('pool/mnt/child/c.txt', 'c');
		await put('pool/media/film.txt', 'film');
	});

	it('changes things only in datasets on the list', async () => {
		expect(await w.mkdir('/pool/mnt', 'new')).toBe('/pool/mnt/new');
		expect((await w.upload('/pool/mnt/plain', 'up.txt', Readable.from(['x']))).name).toBe('up.txt');
		await fails(w.mkdir('/pool/media', 'x'), 403, /not on the writable list/);
		await fails(w.upload('/pool/media', 'x.txt', Readable.from(['x'])), 403, /not on the writable list/);
		await fails(w.rename('/pool/media/film.txt', 'other.txt'), 403, /not on the writable list/);
		await fails(w.remove(['/pool/media/film.txt']), 403, /not on the writable list/);
		await fails(w.copy(['/pool/mnt/keep.txt'], '/pool/media'), 403, /not on the writable list/);
		expect(await names('pool/media')).toEqual(['film.txt']);
	});

	it('refuses a move that would take something out of, or put something into, a dataset that is not listed', async () => {
		await fails(w.move(['/pool/media/film.txt'], '/pool/mnt'), 403, /not on the writable list/);
		await fails(w.move(['/pool/mnt/keep.txt'], '/pool/media'), 403, /not on the writable list/);
		expect(await names('pool/media')).toEqual(['film.txt']);
		expect(await readFile(path.join(dir, 'pool/mnt/keep.txt'), 'utf8')).toBe('keep');
	});

	it('leaves a child dataset alone unless the entry includes children', async () => {
		await fails(w.mkdir('/pool/mnt/child', 'x'), 403, /dataset of its own/);
		await fails(w.remove(['/pool/mnt/child/c.txt']), 403, /dataset of its own/);
		rules = [{ dataset: 'pool/mnt', children: true }];
		expect(await w.mkdir('/pool/mnt/child', 'x')).toBe('/pool/mnt/child/x');
		expect(await w.remove(['/pool/mnt/child/c.txt'])).toBe(1);
	});

	it('follows the list as it changes, with no restart', async () => {
		await fails(w.mkdir('/pool/media', 'x'), 403, /not on the writable list/);
		rules = [...rules, { dataset: 'pool/media', children: false }];
		expect(await w.mkdir('/pool/media', 'x')).toBe('/pool/media/x');
		rules = [];
		await fails(w.mkdir('/pool/mnt', 'y'), 403, /not on the writable list/);
	});

	it('is only a limit: with no policy the mount decides, as before', async () => {
		const plain = await FileStore.open(dir, { deviceOf });
		expect(await plain.mkdir('/pool/media', 'free')).toBe('/pool/media/free');
	});

	it('says whether a folder is writable, and why not', async () => {
		expect(await w.writeStatus('/pool/mnt')).toEqual({ writable: true, reason: null });
		expect(await w.writeStatus('/pool/mnt/plain')).toEqual({ writable: true, reason: null });
		expect((await w.writeStatus('/pool/media')).reason).toMatch(/not on the writable list/);
		expect((await w.writeStatus('/pool/mnt/child')).reason).toMatch(/dataset of its own/);
		expect((await w.writeStatus('/pool')).reason).toMatch(/pools can not be changed/);
		expect((await w.writeStatus('/')).reason).toMatch(/pools can not be changed/);
		expect((await w.writeStatus('/pool/mnt/missing')).writable).toBe(false);
	});
});
