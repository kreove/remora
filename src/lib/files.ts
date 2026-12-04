/**
 * Paths and names for the file browser, shared by the server (which checks everything again)
 * and the browser. Paths are always absolute, `/`-separated and relative to the files root:
 * `/` is the root, `/minivault/media` a folder below it. Never a real path on a disk.
 */

export type FileKind = 'dir' | 'file' | 'link' | 'other';

export interface FileEntry {
	name: string;
	kind: FileKind;
	/** Bytes; null for folders. */
	size: number | null;
	/** Epoch ms. */
	modified: number | null;
	/** Unix permission bits (e.g. 0o644), when known. */
	mode: number | null;
	uid: number | null;
	gid: number | null;
	/** Symbolic links: where it points (shown, never followed). */
	target?: string;
}

export interface FileListing {
	path: string;
	entries: FileEntry[];
	/** More entries than listed. */
	truncated: boolean;
}

/** Most entries one folder listing returns. */
export const MAX_LISTING = 20_000;

/** Most items one request may act on. */
export const MAX_ITEMS = 500;

export class PathError extends Error {
	override name = 'PathError';
}

/** A file or folder name: no `/`, no control characters, not `.` or `..`, at most 255 bytes. */
export function checkName(name: unknown): string {
	if (typeof name !== 'string' || name.length === 0) throw new PathError('A name is needed.');
	if (name === '.' || name === '..') throw new PathError(`"${name}" is not a usable name.`);
	if (/[/\\\u0000-\u001f]/.test(name)) throw new PathError('A name can not contain / \\ or control characters.');
	if (new TextEncoder().encode(name).length > 255) throw new PathError('That name is too long (255 bytes at most).');
	if (name !== name.trim() || name.endsWith('.')) throw new PathError('A name can not start or end with a space, or end with a dot.');
	return name;
}

/** Normalizes to `/a/b` (no trailing slash, `/` for the root). Refuses `..`, `.` parts, backslashes and NUL. */
export function normalizePath(path: unknown): string {
	if (typeof path !== 'string' || !path.startsWith('/')) throw new PathError('A path starts with /.');
	if (/[\u0000-\u001f\\]/.test(path)) throw new PathError('That path has characters that are not allowed.');
	const parts = path.split('/').filter((p) => p !== '');
	for (const part of parts) {
		if (part === '.' || part === '..') throw new PathError('A path can not contain . or .. parts.');
		if (new TextEncoder().encode(part).length > 255) throw new PathError('A name in that path is too long.');
	}
	return `/${parts.join('/')}`;
}

export function pathParts(path: string): string[] {
	return path.split('/').filter(Boolean);
}

export function joinPath(dir: string, name: string): string {
	return dir === '/' ? `/${name}` : `${dir}/${name}`;
}

export function parentPath(path: string): string {
	const parts = pathParts(path);
	parts.pop();
	return `/${parts.join('/')}`;
}

export function baseName(path: string): string {
	return pathParts(path).at(-1) ?? '';
}

/** Is `path` the folder itself or something below it? */
export function isInside(folder: string, path: string): boolean {
	return folder === '/' || path === folder || path.startsWith(`${folder}/`);
}

/** "name (2).ext" for the nth copy of a name. */
export function numberedName(name: string, n: number): string {
	const dot = name.lastIndexOf('.');
	if (dot <= 0) return `${name} (${n})`;
	return `${name.slice(0, dot)} (${n})${name.slice(dot)}`;
}

/** Explorer-like type column. */
export function describeType(entry: Pick<FileEntry, 'kind' | 'name'>): string {
	if (entry.kind === 'dir') return 'File folder';
	if (entry.kind === 'link') return 'Shortcut';
	if (entry.kind === 'other') return 'Special file';
	const dot = entry.name.lastIndexOf('.');
	if (dot <= 0 || dot === entry.name.length - 1) return 'File';
	return `${entry.name.slice(dot + 1).toUpperCase()} file`;
}

export type SortKey = 'name' | 'modified' | 'type' | 'size';

/** Folders first, then by the chosen column; names compare the way Explorer does (numbers by value, case ignored). */
export function sortEntries<T extends FileEntry>(entries: T[], key: SortKey, descending: boolean): T[] {
	const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
	const dir = descending ? -1 : 1;
	return [...entries].sort((a, b) => {
		const aDir = a.kind === 'dir' ? 0 : 1;
		const bDir = b.kind === 'dir' ? 0 : 1;
		if (aDir !== bDir) return aDir - bDir;
		let c = 0;
		if (key === 'modified') c = (a.modified ?? 0) - (b.modified ?? 0);
		else if (key === 'size') c = (a.size ?? 0) - (b.size ?? 0);
		else if (key === 'type') c = collator.compare(describeType(a), describeType(b));
		if (c === 0) c = collator.compare(a.name, b.name);
		return c * dir;
	});
}

/** "rwxr-xr-x" (with a leading d or l) from unix permission bits. */
export function modeString(mode: number | null, kind: FileKind): string {
	if (mode === null) return '–';
	const bits = 'rwxrwxrwx';
	let out = kind === 'dir' ? 'd' : kind === 'link' ? 'l' : '-';
	for (let i = 0; i < 9; i++) out += mode & (1 << (8 - i)) ? bits[i] : '-';
	return out;
}
