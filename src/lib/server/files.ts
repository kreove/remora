/**
 * The file store behind the Files page: list, make folders, rename, move, copy, delete,
 * upload and download, all inside one root folder (REMORA_FILES_ROOT). In the cluster that
 * folder holds NFS mounts of file03's datasets, mirroring /mnt, so what can be changed is
 * decided by what is mounted and whether it is mounted read-only.
 *
 * Rules the rest of the app relies on:
 * - Every path is checked: no `..`, and the real folder (after symlinks) must be inside the root.
 * - Symbolic links are shown but never followed or opened; deleting one removes the link.
 * - Nothing is overwritten. A name that exists is a conflict: refused, or (when asked) the
 *   new one gets a number.
 * - A folder that contains another filesystem (a mounted dataset) is never deleted or moved
 *   across filesystems: a recursive delete would empty the other dataset.
 * - The root, and the folders directly below it (the pools), can not be changed.
 * - A mounted dataset's own folder can not be renamed, moved or deleted (that would empty it).
 * - With `mountsOnly`, nothing is ever written to a folder that is on the same filesystem as the
 *   root: those are the container's own folders, and must not fill its disk.
 * - With a `writePolicy` (the writable-datasets setting), nothing is written to a folder it refuses, whatever the
 *   mount allows. It is checked in the same place as `mountsOnly`, which every change goes through. A mount that is
 *   read-only still wins: the policy can only narrow what the mount and the file server already allow.
 */
import { constants, createReadStream, createWriteStream, type Stats } from 'node:fs';
import { access, cp, link, lstat, mkdir, open, readdir, readlink, realpath, rename, rm, stat, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { zipStream, type ZipFile, type ZipOptions } from './zip.ts';
import {
	checkName,
	type FileEntry,
	type FileKind,
	type FileListing,
	isInside,
	joinPath,
	MAX_LISTING,
	normalizePath,
	numberedName,
	parentPath,
	baseName,
	pathParts,
	PathError
} from '../files.ts';

/** A problem the person can act on: wrong input, no such file, a name already taken, no permission. */
export class FileError extends Error {
	override name = 'FileError';
	readonly status: 400 | 403 | 404 | 409 | 500;
	readonly conflicts: string[] | undefined;
	constructor(status: FileError['status'], message: string, conflicts?: string[]) {
		super(message);
		this.status = status;
		this.conflicts = conflicts;
	}
}

export type Conflict = 'fail' | 'rename';

/** Turns a Node file system error into a message for the page. */
export function friendlyError(err: unknown, where: string): FileError {
	if (err instanceof FileError) return err;
	if (err instanceof PathError) return new FileError(400, err.message);
	const e = err as NodeJS.ErrnoException;
	switch (e.code) {
		case 'ENOENT':
			return new FileError(404, `${where} does not exist (it may have just been moved or deleted).`);
		case 'EEXIST':
			return new FileError(409, `${where} already exists.`);
		case 'ENOTEMPTY':
			return new FileError(409, `${where} is not empty.`);
		case 'EACCES':
		case 'EPERM':
			return new FileError(403, `No permission for ${where}. Remora runs as one user (uid 1000, nfs_user on file03), and the file or folder's owner and permissions don't allow that user to do this.`);
		case 'EROFS':
			return new FileError(403, `${where} is on a read-only mount.`);
		case 'ENOTDIR':
			return new FileError(400, `${where} is not a folder.`);
		case 'EISDIR':
			return new FileError(400, `${where} is a folder.`);
		case 'ENOSPC':
			return new FileError(409, 'There is no space left there.');
		case 'EDQUOT':
			return new FileError(409, 'The dataset has reached its quota.');
		case 'EBUSY':
			return new FileError(409, `${where} is in use (or is a mounted dataset).`);
		default:
			return new FileError(500, `${where}: ${e.message ?? String(err)}`);
	}
}

function kindOf(s: { isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }): FileKind {
	return s.isDirectory() ? 'dir' : s.isFile() ? 'file' : s.isSymbolicLink() ? 'link' : 'other';
}

export interface FileStoreOptions {
	/** Which filesystem a folder is on. Only tests change this (to simulate a mounted dataset). */
	deviceOf?: (absPath: string, stats: Stats) => number;
	/** Refuse writes to folders that are not on a mounted filesystem of their own (see the header). */
	mountsOnly?: boolean;
	/** A folder listing that takes longer than this fails, instead of hanging on a stuck mount. */
	listTimeoutMs?: number;
	/** Decides where changes are allowed: the reason a change inside this folder (path under the root) is refused, or null. */
	writePolicy?: (rel: string) => Promise<string | null>;
}

/** Most entries one zip holds; past this the zip ends with a note saying what was left out. */
export const MAX_ARCHIVE_ENTRIES = 200_000;

export class FileStore {
	readonly root: string;
	readonly #deviceOf: (absPath: string, stats: Stats) => number;
	readonly #mountsOnly: boolean;
	readonly #listTimeoutMs: number;
	readonly #writePolicy: ((rel: string) => Promise<string | null>) | null;
	#rootDevice = 0;

	private constructor(root: string, options: FileStoreOptions) {
		this.root = root;
		this.#deviceOf = options.deviceOf ?? ((_p, s) => s.dev);
		this.#mountsOnly = options.mountsOnly ?? false;
		this.#listTimeoutMs = options.listTimeoutMs ?? 30_000;
		this.#writePolicy = options.writePolicy ?? null;
	}

	/** The root must exist and be a folder. */
	static async open(rootDir: string, options: FileStoreOptions = {}): Promise<FileStore> {
		const real = await realpath(path.resolve(rootDir));
		if (!(await stat(real)).isDirectory()) throw new Error(`REMORA_FILES_ROOT ${rootDir} is not a folder`);
		const store = new FileStore(real, options);
		store.#rootDevice = store.#deviceOf(real, await lstat(real));
		return store;
	}

	/** Where a (checked) path is on disk, without looking at it. */
	#abs(rel: string): string {
		return path.join(this.root, ...pathParts(rel));
	}

	#inside(real: string): boolean {
		const r = path.relative(this.root, real);
		return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
	}

	/**
	 * The on-disk path of an existing item, after checks. The folder that holds it is resolved
	 * through symlinks and must be inside the root; the item itself is not followed.
	 */
	async #existing(rel: string): Promise<{ abs: string; stat: Stats }> {
		const clean = normalizePath(rel);
		if (clean === '/') return { abs: this.root, stat: await lstat(this.root) };
		const abs = this.#abs(clean);
		const parent = await realpath(path.dirname(abs));
		if (!this.#inside(parent)) throw new FileError(403, 'That path leaves the files root.');
		const real = path.join(parent, path.basename(abs));
		return { abs: real, stat: await lstat(real) };
	}

	async #folder(rel: string): Promise<string> {
		const clean = normalizePath(rel);
		const abs = this.#abs(clean);
		const real = await realpath(abs);
		if (!this.#inside(real)) throw new FileError(403, 'That path leaves the files root.');
		if (!(await stat(real)).isDirectory()) throw new FileError(400, `${clean} is not a folder.`);
		return real;
	}

	async #absent(abs: string, shown: string): Promise<void> {
		try {
			await lstat(abs);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
			throw err;
		}
		throw new FileError(409, `${shown} already exists.`, [shown]);
	}

	/** With mountsOnly: refuse to write into a folder that is on the root's own filesystem. */
	async #assertWritable(dirAbs: string): Promise<void> {
		const shown = '/' + path.relative(this.root, dirAbs).split(path.sep).filter(Boolean).join('/');
		if (this.#mountsOnly && this.#deviceOf(dirAbs, await lstat(dirAbs)) === this.#rootDevice) {
			throw new FileError(403, `${shown === '/' ? 'The top level' : shown} is not a mounted dataset, so nothing can be changed there. Open a folder inside a pool.`);
		}
		if (this.#writePolicy) {
			const why = await this.#writePolicy(shown);
			if (why) throw new FileError(403, why);
		}
	}

	/**
	 * Whether a change inside the folder at `rel` would be accepted right now, and if not why: the writable-datasets
	 * policy first, then what the mount and the file server say (an access check as Remora's own user, nothing written).
	 */
	async writeStatus(rel: string): Promise<{ writable: boolean; reason: string | null }> {
		const clean = normalizePath(rel);
		if (pathParts(clean).length < 2) return { writable: false, reason: 'The top level and the pools can not be changed from here.' };
		if (this.#writePolicy) {
			const why = await this.#writePolicy(clean);
			if (why) return { writable: false, reason: why };
		}
		return this.accessStatus(clean);
	}

	/** What the mount and the file server say about changing things in the folder at `rel`: an access check as Remora's own user, nothing written. */
	async accessStatus(rel: string): Promise<{ writable: boolean; reason: string | null }> {
		const clean = normalizePath(rel);
		try {
			await this.#withinTime(access(this.#abs(clean), constants.W_OK), clean);
			return { writable: true, reason: null };
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (code === 'EROFS') return { writable: false, reason: "Read-only: the mount, or the file server's export for this dataset, does not allow changes." };
			if (code === 'EACCES' || code === 'EPERM') return { writable: false, reason: "Remora's user (uid 1000, nfs_user on file03) has no permission to change things in this folder." };
			if (code === 'ENOENT') return { writable: false, reason: 'This folder does not exist.' };
			throw err;
		}
	}

	/** The folder of a mounted dataset itself: removing or renaming it would empty the dataset. */
	async #assertNotMountPoint(abs: string, shown: string): Promise<void> {
		const own = await lstat(abs);
		if (!own.isDirectory()) return;
		const parent = await lstat(path.dirname(abs));
		if (this.#deviceOf(abs, own) !== this.#deviceOf(path.dirname(abs), parent)) {
			throw new FileError(400, `${shown} is a mounted dataset; it can't be renamed, moved or deleted from here.`);
		}
	}

	/**
	 * Whether the folder at `rel` is a filesystem of its own (a mounted dataset) rather than a plain folder of the
	 * parent's. null when there is no such folder. Reads only the folder and its parent, never follows links.
	 */
	async isMountPoint(rel: string): Promise<boolean | null> {
		const clean = normalizePath(rel);
		if (clean === '/') return false;
		const abs = this.#abs(clean);
		try {
			const [own, parent] = await this.#withinTime(Promise.all([lstat(abs), lstat(path.dirname(abs))]), clean);
			return own.isDirectory() && this.#deviceOf(abs, own) !== this.#deviceOf(path.dirname(abs), parent);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
			throw err;
		}
	}

	/** Protected: the root and the folders directly below it (the pools). */
	#protect(rel: string, what: string): void {
		const depth = pathParts(rel).length;
		if (depth === 0) throw new FileError(400, `The files root can not be ${what}.`);
		if (depth === 1) throw new FileError(400, `${baseName(rel)} is a pool; Remora does not ${what === 'deleted' ? 'delete' : 'change'} pools from here.`);
	}

	/** A stuck mount (the file server is down) makes calls hang, not fail: give up after a while. */
	#withinTime<T>(work: Promise<T>, shown: string): Promise<T> {
		let timer: ReturnType<typeof setTimeout>;
		const limit = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new FileError(500, `${shown} did not answer in time. The file server may be down or the mount stuck.`)), this.#listTimeoutMs);
		});
		return Promise.race([work, limit]).finally(() => clearTimeout(timer));
	}

	async list(rel: string): Promise<FileListing> {
		let clean = String(rel);
		try {
			clean = normalizePath(rel);
			const dir = await this.#folder(clean);
			const dirents = await this.#withinTime(readdir(dir, { withFileTypes: true }), clean);
			const truncated = dirents.length > MAX_LISTING;
			const slice = dirents.slice(0, MAX_LISTING);
			const entries: FileEntry[] = new Array(slice.length);
			let next = 0;
			const worker = async () => {
				while (next < slice.length) {
					const i = next++;
					const d = slice[i]!;
					try {
						const s = await lstat(path.join(dir, d.name));
						const kind = kindOf(s);
						const entry: FileEntry = {
							name: d.name,
							kind,
							size: kind === 'dir' ? null : s.size,
							modified: s.mtimeMs,
							mode: s.mode & 0o7777,
							uid: s.uid,
							gid: s.gid
						};
						if (kind === 'link') entry.target = await readlink(path.join(dir, d.name)).catch(() => '');
						entries[i] = entry;
					} catch {
						// Gone between readdir and lstat.
						entries[i] = { name: d.name, kind: 'other', size: null, modified: null, mode: null, uid: null, gid: null };
					}
				}
			};
			await Promise.all(Array.from({ length: Math.min(32, slice.length) }, worker));
			return { path: clean, entries, truncated };
		} catch (err) {
			throw friendlyError(err, clean);
		}
	}

	async mkdir(parent: string, name: string): Promise<string> {
		try {
			const dir = await this.#folder(parent);
			await this.#assertWritable(dir);
			const clean = checkName(name);
			await this.#absent(path.join(dir, clean), clean);
			await mkdir(path.join(dir, clean));
			return joinPath(normalizePath(parent), clean);
		} catch (err) {
			throw friendlyError(err, parent);
		}
	}

	async rename(rel: string, newName: string): Promise<string> {
		const clean = normalizePath(rel);
		try {
			this.#protect(clean, 'renamed');
			const name = checkName(newName);
			const { abs } = await this.#existing(clean);
			await this.#assertNotMountPoint(abs, baseName(clean));
			await this.#assertWritable(path.dirname(abs));
			if (name === baseName(clean)) return clean;
			const dest = path.join(path.dirname(abs), name);
			await this.#absent(dest, name);
			await rename(abs, dest);
			return joinPath(parentPath(clean), name);
		} catch (err) {
			throw friendlyError(err, clean);
		}
	}

	/** Folders (and their folders, and so on) below `abs` that are another filesystem than `dev`. */
	async #foreignMounts(abs: string, dev: number): Promise<string | null> {
		const queue = [abs];
		while (queue.length) {
			const dir = queue.pop()!;
			const dirents = await readdir(dir, { withFileTypes: true });
			for (const d of dirents) {
				if (!d.isDirectory()) continue;
				const sub = path.join(dir, d.name);
				const s = await lstat(sub);
				if (this.#deviceOf(sub, s) !== dev) return sub;
				queue.push(sub);
			}
		}
		return null;
	}

	async #assertSingleFilesystem(abs: string, s: Stats, shown: string): Promise<void> {
		if (!s.isDirectory()) return;
		const foreign = await this.#foreignMounts(abs, this.#deviceOf(abs, s));
		if (foreign) {
			const inner = path.relative(this.root, foreign).split(path.sep).join('/');
			throw new FileError(409, `${shown} contains another dataset (/${inner}); delete or move that one on its own, not as part of ${shown}.`);
		}
	}

	/** Where each item goes, resolving names that already exist. Nothing is changed here. */
	async #plan(rels: string[], destDir: string, conflict: Conflict, moving = false): Promise<Array<{ src: string; abs: string; stat: Stats; dest: string; name: string }>> {
		const dir = await this.#folder(destDir);
		await this.#assertWritable(dir);
		const destClean = normalizePath(destDir);
		const taken = new Set<string>();
		const plan = [];
		const conflicts: string[] = [];
		for (const rel of rels) {
			const src = normalizePath(rel);
			this.#protect(src, 'moved');
			const { abs, stat: s } = await this.#existing(src);
			if (moving) {
				await this.#assertNotMountPoint(abs, baseName(src));
				await this.#assertWritable(path.dirname(abs));
			}
			if (s.isDirectory() && isInside(src, destClean)) throw new FileError(400, `${baseName(src)} can not go into itself.`);
			let name = baseName(src);
			// Moving something to the folder it is already in changes nothing.
			if (moving && path.join(dir, name) === abs) {
				plan.push({ src, abs, stat: s, dest: abs, name });
				continue;
			}
			const exists = async (n: string) => taken.has(n) || (await lstat(path.join(dir, n)).then(() => true, () => false));
			if (await exists(name)) {
				if (conflict === 'fail') {
					conflicts.push(name);
					continue;
				}
				let n = 2;
				while (await exists(numberedName(name, n))) n++;
				name = numberedName(name, n);
			}
			taken.add(name);
			plan.push({ src, abs, stat: s, dest: path.join(dir, name), name });
		}
		if (conflicts.length) {
			throw new FileError(409, `${conflicts.length === 1 ? `"${conflicts[0]}" already exists` : `${conflicts.length} items already exist`} in ${destClean}.`, conflicts);
		}
		return plan;
	}

	async move(rels: string[], destDir: string, conflict: Conflict = 'fail'): Promise<number> {
		try {
			const plan = await this.#plan(rels, destDir, conflict, true);
			const todo = plan.filter((p) => p.abs !== p.dest);
			for (const p of todo) await this.#assertSingleFilesystem(p.abs, p.stat, baseName(p.src));
			for (const p of todo) {
				try {
					await rename(p.abs, p.dest);
				} catch (err) {
					if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
					// Another filesystem: copy, then delete the original only if the copy worked.
					await cp(p.abs, p.dest, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true, preserveTimestamps: true });
					await rm(p.abs, { recursive: true });
				}
			}
			return todo.length;
		} catch (err) {
			throw friendlyError(err, destDir);
		}
	}

	async copy(rels: string[], destDir: string, conflict: Conflict = 'rename'): Promise<number> {
		try {
			const plan = await this.#plan(rels, destDir, conflict);
			for (const p of plan) {
				await cp(p.abs, p.dest, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true, preserveTimestamps: true });
			}
			return plan.length;
		} catch (err) {
			throw friendlyError(err, destDir);
		}
	}

	async remove(rels: string[]): Promise<number> {
		try {
			const items = [];
			for (const rel of rels) {
				const clean = normalizePath(rel);
				this.#protect(clean, 'deleted');
				const { abs, stat: s } = await this.#existing(clean);
				await this.#assertNotMountPoint(abs, baseName(clean));
				await this.#assertWritable(path.dirname(abs));
				await this.#assertSingleFilesystem(abs, s, baseName(clean));
				items.push({ abs, s });
			}
			for (const { abs, s } of items) {
				if (s.isDirectory()) await rm(abs, { recursive: true });
				else await unlink(abs);
			}
			return items.length;
		} catch (err) {
			throw friendlyError(err, rels.length === 1 ? rels[0]! : 'those items');
		}
	}

	/**
	 * Writes the stream to a new file `name` in `destDir`. It is written under a temporary name
	 * and only gets its real name when complete, so a failed or cancelled upload leaves nothing
	 * behind. Refuses a name that exists, or (with `conflict: "rename"`) numbers it.
	 */
	async upload(destDir: string, name: string, body: Readable, conflict: Conflict = 'fail', signal?: AbortSignal): Promise<{ name: string; size: number }> {
		const tmpName = `.remora-upload-${randomBytes(6).toString('hex')}`;
		let tmp: string | null = null;
		try {
			const dir = await this.#folder(destDir);
			await this.#assertWritable(dir);
			let finalName = checkName(name);
			if (conflict === 'fail') await this.#absent(path.join(dir, finalName), finalName);
			tmp = path.join(dir, tmpName);
			const out = createWriteStream(tmp, { flags: 'wx', mode: 0o666 });
			await pipeline(body, out, ...(signal ? [{ signal }] : []));
			const size = (await stat(tmp)).size;
			if (conflict === 'rename') {
				let n = 2;
				const original = finalName;
				while (await lstat(path.join(dir, finalName)).then(() => true, () => false)) finalName = numberedName(original, n++);
			}
			try {
				// link() fails if the name exists, unlike rename(), which would replace it.
				await link(tmp, path.join(dir, finalName));
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new FileError(409, `${finalName} already exists.`, [finalName]);
				throw err;
			}
			await unlink(tmp);
			tmp = null;
			return { name: finalName, size };
		} catch (err) {
			throw friendlyError(err, destDir);
		} finally {
			if (tmp) await unlink(tmp).catch(() => {});
		}
	}

	/** A regular file ready to send: its size and a function that opens it (optionally a byte range). */
	async download(rel: string): Promise<{ name: string; size: number; modified: number; open(range?: { start: number; end: number }): Readable }> {
		const clean = normalizePath(rel);
		try {
			const { abs, stat: s } = await this.#existing(clean);
			if (s.isSymbolicLink()) throw new FileError(400, `${baseName(clean)} is a shortcut; Remora does not follow those.`);
			if (!s.isFile()) throw new FileError(400, `${baseName(clean)} is not a file.`);
			return { name: baseName(clean), size: s.size, modified: s.mtimeMs, open: (range) => createReadStream(abs, range) };
		} catch (err) {
			throw friendlyError(err, clean);
		}
	}

	/**
	 * Everything in the named items of `dir` (folders with all they hold) as a streamed zip. Shortcuts
	 * are not followed and are left out, as are files that can't be read; what was left out is listed
	 * in REMORA-NOTES.txt at the top of the archive. The items must exist before the stream starts,
	 * so a wrong name is an error, not a broken download.
	 */
	async archive(dir: string, names: string[], options: ZipOptions & { maxEntries?: number } = {}): Promise<{ filename: string; stream: Readable }> {
		const dirClean = normalizePath(dir);
		let items: Array<{ name: string; abs: string }>;
		try {
			await this.#folder(dirClean);
			items = [];
			for (const name of names) {
				if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes(String.fromCharCode(0))) throw new FileError(400, `"${name}" is not a name in ${dirClean}.`);
				try {
					const { abs } = await this.#existing(joinPath(dirClean, name));
					items.push({ name, abs });
				} catch (err) {
					throw friendlyError(err, joinPath(dirClean, name));
				}
			}
			if (!items.length) throw new FileError(400, 'Pick at least one item.');
		} catch (err) {
			throw friendlyError(err, dirClean);
		}
		const maxEntries = options.maxEntries ?? MAX_ARCHIVE_ENTRIES;
		const left: string[] = [];
		const state = { count: 0, full: false };

		const walk = async function* (abs: string, inside: string): AsyncGenerator<ZipFile> {
			if (state.full) return;
			let st: Stats;
			try {
				st = await lstat(abs);
			} catch {
				left.push(`${inside} (gone)`);
				return;
			}
			if (st.isSymbolicLink()) {
				left.push(`${inside} (shortcut)`);
				return;
			}
			if (state.count >= maxEntries) {
				state.full = true;
				return;
			}
			if (st.isDirectory()) {
				state.count++;
				yield { name: `${inside}/`, kind: 'dir', mtime: st.mtimeMs, mode: st.mode, size: 0 };
				let children: string[];
				try {
					children = (await readdir(abs)).sort((a, b) => a.localeCompare(b));
				} catch {
					left.push(`${inside}/ (folder could not be read)`);
					return;
				}
				for (const child of children) yield* walk(path.join(abs, child), `${inside}/${child}`);
			} else if (st.isFile()) {
				let handle;
				try {
					handle = await open(abs, 'r');
				} catch {
					left.push(`${inside} (no permission to read it)`);
					return;
				}
				state.count++;
				yield { name: inside, kind: 'file', mtime: st.mtimeMs, mode: st.mode, size: st.size, open: () => handle.createReadStream() };
			} else {
				left.push(`${inside} (not a regular file)`);
			}
		};

		async function* all(): AsyncGenerator<ZipFile> {
			for (const item of items) yield* walk(item.abs, item.name);
			if (left.length || state.full) {
				const text = [
					'Remora could not put everything in this zip.',
					'',
					...(state.full ? [`It stopped after ${maxEntries} items; the rest is not included.`, ''] : []),
					...(left.length ? ['Left out:', ...left.map((l) => `  ${l}`)] : [])
				].join(String.fromCharCode(10));
				yield { name: 'REMORA-NOTES.txt', kind: 'file', mtime: Date.now(), mode: 0o644, size: text.length, open: () => Readable.from([Buffer.from(text, 'utf8')]) };
			}
		}

		const filename = `${names.length === 1 ? names[0]! : baseName(dirClean) || 'files'}.zip`;
		return { filename, stream: Readable.from(zipStream(all(), options)) };
	}
}
