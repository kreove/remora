/**
 * The state and actions behind the Files page: where you are, what is listed and selected,
 * the clipboard, back/forward history, uploads. The page and its components only draw this.
 * Every change goes to the server, which checks sign-in, rights and paths again.
 */
import { type FileEntry, type FileListing, isInside, joinPath, normalizePath, numberedName, parentPath, sortEntries, type SortKey } from './files.ts';
import { href } from './href.ts';
import { postJson } from './write.ts';

export interface UploadItem {
	id: number;
	name: string;
	dir: string;
	size: number;
	sent: number;
	state: 'queued' | 'sending' | 'done' | 'failed' | 'cancelled';
	error?: string;
	abort?: () => void;
}

export type Dialog =
	| { kind: 'delete'; paths: string[]; label: string }
	| { kind: 'conflict'; message: string; names: string[]; keepBoth: () => void }
	| { kind: 'properties'; path: string; entry: FileEntry };

export interface Clipboard {
	paths: string[];
	mode: 'copy' | 'cut';
}

const UPLOAD_CONCURRENCY = 3;

export class FilesModel {
	path = $state('/');
	entries = $state.raw<FileEntry[]>([]);
	truncated = $state(false);
	/** A hint about the folder shown (e.g. a dataset Remora can't reach), from the listing. */
	notice = $state<string | null>(null);
	/** Whether changes in this folder would be accepted, and why not; null when the listing didn't say. */
	writable = $state<boolean | null>(null);
	readOnlyReason = $state<string | null>(null);
	loading = $state(false);
	/** A problem with the folder itself (does not exist, no permission). */
	loadError = $state<string | null>(null);
	/** The last change that failed, shown in a bar above the list. */
	error = $state<string | null>(null);
	busy = $state(false);

	filter = $state('');
	sortKey = $state<SortKey>('name');
	sortDesc = $state(false);

	selected = $state.raw(new Set<string>());
	anchor = $state<string | null>(null);
	/** The item being renamed. */
	renaming = $state<string | null>(null);
	clipboard = $state.raw<Clipboard | null>(null);
	dialog = $state<Dialog | null>(null);
	uploads = $state<UploadItem[]>([]);

	#history = $state.raw<string[]>(['/']);
	#index = $state(0);
	#loadSeq = 0;
	#abort: AbortController | null = null;
	#uploadId = 0;
	#queue: Array<() => Promise<void>> = [];
	#running = 0;
	/** Called after the folder contents may have changed (the tree reloads). */
	onChanged: (() => void) | null = null;

	/** Listed entries: filtered, folders first, sorted. */
	view = $derived.by(() => {
		const q = this.filter.trim().toLowerCase();
		const list = q ? this.entries.filter((e) => e.name.toLowerCase().includes(q)) : this.entries;
		return sortEntries(list, this.sortKey, this.sortDesc);
	});

	canBack = $derived(this.#index > 0);
	canForward = $derived(this.#index < this.#history.length - 1);
	canUp = $derived(this.path !== '/');

	selectedEntries = $derived(this.view.filter((e) => this.selected.has(e.name)));
	selectedBytes = $derived(this.selectedEntries.reduce((n, e) => n + (e.size ?? 0), 0));

	pathOf(name: string): string {
		return joinPath(this.path, name);
	}

	// ----- navigation -----

	async go(path: string, record = true): Promise<void> {
		let clean: string;
		try {
			clean = normalizePath(path);
		} catch (err) {
			this.error = (err as Error).message;
			return;
		}
		if (record && clean !== this.path) {
			this.#history = [...this.#history.slice(0, this.#index + 1), clean];
			this.#index = this.#history.length - 1;
		}
		this.path = clean;
		this.filter = '';
		this.clearSelection();
		this.renaming = null;
		await this.refresh();
	}

	back(): void {
		if (!this.canBack) return;
		this.#index--;
		void this.#show(this.#history[this.#index]!);
	}

	forward(): void {
		if (!this.canForward) return;
		this.#index++;
		void this.#show(this.#history[this.#index]!);
	}

	up(): void {
		if (this.canUp) void this.go(parentPath(this.path));
	}

	async #show(path: string): Promise<void> {
		this.path = path;
		this.filter = '';
		this.clearSelection();
		await this.refresh();
	}

	async refresh(): Promise<void> {
		const seq = ++this.#loadSeq;
		this.#abort?.abort();
		const ctl = (this.#abort = new AbortController());
		this.loading = true;
		try {
			const res = await fetch(`/api/files?path=${encodeURIComponent(this.path)}`, { signal: ctl.signal });
			const body = await res.json().catch(() => null);
			if (seq !== this.#loadSeq) return;
			if (!res.ok) {
				this.loadError = (body as { message?: string } | null)?.message ?? `HTTP ${res.status}`;
				this.entries = [];
				this.notice = null;
				this.writable = null;
				this.readOnlyReason = null;
				return;
			}
			const listing = body as FileListing;
			this.entries = listing.entries;
			this.truncated = listing.truncated;
			this.notice = listing.notice ?? null;
			this.writable = listing.writable ?? null;
			this.readOnlyReason = listing.readOnlyReason ?? null;
			this.loadError = null;
			// Selection can only hold names that still exist.
			const names = new Set(listing.entries.map((e) => e.name));
			const kept = [...this.selected].filter((n) => names.has(n));
			if (kept.length !== this.selected.size) this.selected = new Set(kept);
		} catch (err) {
			if ((err as Error).name === 'AbortError') return;
			if (seq === this.#loadSeq) this.loadError = `Could not reach Remora: ${(err as Error).message}`;
		} finally {
			if (seq === this.#loadSeq) this.loading = false;
		}
	}

	// ----- selection -----

	clearSelection(): void {
		this.selected = new Set();
		this.anchor = null;
	}

	/** Click semantics of Explorer: plain click selects one, Ctrl toggles, Shift extends from the anchor. */
	select(name: string, mods: { ctrl?: boolean; shift?: boolean } = {}): void {
		const names = this.view.map((e) => e.name);
		if (mods.shift && this.anchor && names.includes(this.anchor)) {
			const a = names.indexOf(this.anchor);
			const b = names.indexOf(name);
			const [from, to] = a < b ? [a, b] : [b, a];
			const range = new Set(names.slice(from, to + 1));
			this.selected = mods.ctrl ? new Set([...this.selected, ...range]) : range;
			return;
		}
		if (mods.ctrl) {
			const next = new Set(this.selected);
			if (!next.delete(name)) next.add(name);
			this.selected = next;
		} else {
			this.selected = new Set([name]);
		}
		this.anchor = name;
	}

	selectAll(): void {
		this.selected = new Set(this.view.map((e) => e.name));
	}

	/** Arrow-key movement; Shift extends the selection. */
	move(delta: number, extend = false): string | null {
		const names = this.view.map((e) => e.name);
		if (!names.length) return null;
		const current = this.anchor && names.includes(this.anchor) ? names.indexOf(this.anchor) : -1;
		const next = Math.max(0, Math.min(names.length - 1, current === -1 ? (delta > 0 ? 0 : names.length - 1) : current + delta));
		const name = names[next]!;
		if (extend) {
			const from = current === -1 ? next : current;
			const [a, b] = from < next ? [from, next] : [next, from];
			this.selected = new Set(names.slice(a, b + 1));
			// The anchor stays where the range began.
			this.anchor = names[from]!;
		} else {
			this.selected = new Set([name]);
			this.anchor = name;
		}
		return name;
	}

	// ----- changes -----

	/** Runs a change: shows the problem if it fails, refreshes the folder when it works. */
	async #change(fn: () => Promise<{ ok: true } | { ok: false; message: string }>): Promise<boolean> {
		this.busy = true;
		this.error = null;
		try {
			const r = await fn();
			if (!r.ok) {
				this.error = r.message;
				return false;
			}
			return true;
		} finally {
			this.busy = false;
			await this.refresh();
			this.onChanged?.();
		}
	}

	async newFolder(): Promise<void> {
		const taken = new Set(this.entries.map((e) => e.name));
		let name = 'New folder';
		for (let n = 2; taken.has(name); n++) name = numberedName('New folder', n);
		const ok = await this.#change(async () => {
			const r = await postJson('/api/files/mkdir', { parent: this.path, name });
			return r.ok ? { ok: true } : r;
		});
		if (ok) {
			this.selected = new Set([name]);
			this.anchor = name;
			this.renaming = name;
		}
	}

	async rename(name: string, newName: string): Promise<void> {
		this.renaming = null;
		const next = newName.trim();
		if (!next || next === name) return;
		const ok = await this.#change(async () => {
			const r = await postJson('/api/files/rename', { path: this.pathOf(name), name: next });
			return r.ok ? { ok: true } : r;
		});
		if (ok) {
			this.selected = new Set([next]);
			this.anchor = next;
		}
	}

	askDelete(names: string[] = [...this.selected]): void {
		if (!names.length) return;
		const label = names.length === 1 ? `"${names[0]}"` : `these ${names.length} items`;
		this.dialog = { kind: 'delete', paths: names.map((n) => this.pathOf(n)), label };
	}

	async confirmDelete(): Promise<void> {
		const d = this.dialog;
		if (d?.kind !== 'delete') return;
		this.dialog = null;
		const ok = await this.#change(async () => {
			const r = await postJson('/api/files/delete', { paths: d.paths });
			return r.ok ? { ok: true } : r;
		});
		if (ok) this.clearSelection();
	}

	copyToClipboard(mode: 'copy' | 'cut', names: string[] = [...this.selected]): void {
		if (!names.length) return;
		this.clipboard = { paths: names.map((n) => this.pathOf(n)), mode };
	}

	isCut(name: string): boolean {
		return this.clipboard?.mode === 'cut' && this.clipboard.paths.includes(this.pathOf(name));
	}

	async paste(dest = this.path): Promise<void> {
		const c = this.clipboard;
		if (!c) return;
		const done = await this.transfer(c.mode === 'cut' ? 'move' : 'copy', c.paths, dest);
		if (done && c.mode === 'cut') this.clipboard = null;
	}

	/** Move or copy items into a folder. A name that exists asks whether to keep both. */
	async transfer(op: 'move' | 'copy', paths: string[], dest: string, conflict?: 'rename'): Promise<boolean> {
		if (op === 'move' && paths.some((p) => parentPath(p) === dest)) return true;
		if (paths.some((p) => isInside(p, dest) && p !== dest && dest !== '/')) {
			this.error = 'A folder can not go into itself.';
			return false;
		}
		const clash: { names: string[]; message: string } = { names: [], message: '' };
		const ok = await this.#change(async () => {
			const r = await postJson(`/api/files/${op}`, { paths, dest, ...(conflict ? { conflict } : { conflict: 'fail' }) });
			if (r.ok) return { ok: true };
			const found = (r.data as { conflicts?: string[] } | undefined)?.conflicts;
			if (found?.length) {
				clash.names = found;
				clash.message = r.message;
				return { ok: true };
			}
			return r;
		});
		if (clash.names.length) {
			this.dialog = { kind: 'conflict', message: clash.message, names: clash.names, keepBoth: () => void this.transfer(op, paths, dest, 'rename') };
			return false;
		}
		return ok;
	}

	showProperties(name: string): void {
		const entry = this.entries.find((e) => e.name === name);
		if (entry) this.dialog = { kind: 'properties', path: this.pathOf(name), entry };
	}

	downloadUrl(name: string, inline = false): string {
		// links, images and players are not `fetch` calls, so the server of the page is put in the address here
		return href(`/api/files/download?path=${encodeURIComponent(this.pathOf(name))}${inline ? '&inline=1' : ''}`);
	}

	/** A file for the preview pane: shown inside the page (images, audio, video) or read as text. Never saved from here. */
	previewUrl(name: string): string {
		return href(`/api/files/download?path=${encodeURIComponent(this.pathOf(name))}&preview=1`);
	}

	/** One zip of items in a folder (the current one by default), downloaded by the browser as it is built. */
	zipUrl(names: string[], dir = this.path): string {
		return href(`/api/files/zip?dir=${encodeURIComponent(dir)}${names.map((n) => `&name=${encodeURIComponent(n)}`).join('')}`);
	}

	// ----- uploads -----

	/** Uploads files into a folder (the current one by default). Names that exist ask whether to keep both. */
	upload(files: Array<{ file: File; dir: string }>, conflict: 'fail' | 'rename' = 'fail'): void {
		const clashes: Array<{ file: File; dir: string }> = [];
		let pending = files.length;
		for (const { file, dir } of files) {
			const item = $state<UploadItem>({ id: ++this.#uploadId, name: file.name, dir, size: file.size, sent: 0, state: 'queued' });
			this.uploads = [...this.uploads, item];
			this.#queue.push(async () => {
				await this.#send(item, file, conflict);
				if (item.state === 'failed' && item.error === 'exists') {
					clashes.push({ file, dir });
					item.state = 'cancelled';
					item.error = 'Already exists';
				}
				if (--pending === 0 && clashes.length) {
					this.dialog = {
						kind: 'conflict',
						message: `${clashes.length === 1 ? `"${clashes[0]!.file.name}" already exists` : `${clashes.length} files already exist`} there.`,
						names: clashes.map((c) => c.file.name),
						keepBoth: () => this.upload(clashes, 'rename')
					};
				}
			});
		}
		this.#pump();
	}

	#pump(): void {
		while (this.#running < UPLOAD_CONCURRENCY && this.#queue.length) {
			const job = this.#queue.shift()!;
			this.#running++;
			void job().finally(() => {
				this.#running--;
				this.#pump();
				if (this.#running === 0 && !this.#queue.length) {
					void this.refresh();
					this.onChanged?.();
				}
			});
		}
	}

	#send(item: UploadItem, file: File, conflict: 'fail' | 'rename'): Promise<void> {
		return new Promise((resolve) => {
			const xhr = new XMLHttpRequest();
			item.state = 'sending';
			item.abort = () => xhr.abort();
			xhr.upload.onprogress = (e) => {
				item.sent = e.loaded;
			};
			xhr.onload = () => {
				if (xhr.status >= 200 && xhr.status < 300) {
					item.state = 'done';
					item.sent = item.size;
				} else {
					const body = (() => {
						try {
							return JSON.parse(xhr.responseText) as { message?: string; conflicts?: string[] };
						} catch {
							return {};
						}
					})();
					item.state = 'failed';
					item.error = xhr.status === 409 && body.conflicts?.length ? 'exists' : (body.message ?? `HTTP ${xhr.status}`);
				}
				resolve();
			};
			xhr.onerror = () => {
				item.state = 'failed';
				item.error = 'Could not reach Remora.';
				resolve();
			};
			xhr.onabort = () => {
				item.state = 'cancelled';
				resolve();
			};
			// XMLHttpRequest is not covered by the browser-wide prefixing of `fetch`
			xhr.open('POST', href(`/api/files/upload?dir=${encodeURIComponent(item.dir)}&name=${encodeURIComponent(file.name)}&conflict=${conflict}`));
			xhr.send(file);
		});
	}

	cancelUpload(item: UploadItem): void {
		if (item.state === 'sending') item.abort?.();
		else if (item.state === 'queued') item.state = 'cancelled';
	}

	clearFinishedUploads(): void {
		this.uploads = this.uploads.filter((u) => u.state === 'queued' || u.state === 'sending');
	}

	/** Creates folders as needed and uploads everything in a dropped folder. */
	async uploadTree(entries: FileSystemEntry[], dest: string): Promise<void> {
		const files: Array<{ file: File; dir: string }> = [];
		const walk = async (entry: FileSystemEntry, dir: string): Promise<void> => {
			if (entry.isFile) {
				const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
				files.push({ file, dir });
			} else if (entry.isDirectory) {
				const r = await postJson('/api/files/mkdir', { parent: dir, name: entry.name });
				// A folder that already exists is fine: the files go into it (and ask about their own names).
				const sub = joinPath(dir, entry.name);
				if (!r.ok && !/already exists/.test(r.message)) {
					this.error = r.message;
					return;
				}
				const reader = (entry as FileSystemDirectoryEntry).createReader();
				for (;;) {
					const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
					if (!batch.length) break;
					for (const child of batch) await walk(child, sub);
				}
			}
		};
		for (const e of entries) await walk(e, dest);
		if (files.length) this.upload(files);
		await this.refresh();
		this.onChanged?.();
	}
}
