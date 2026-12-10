/**
 * The only way Remora changes files. Every change goes through here, so every change is
 * audited: a "requested" entry is written first and the change is refused if that can't be
 * made durable, then an "ok" or "failed" entry follows. The audit names the folder and the
 * items (names only, never file contents).
 *
 * Who may do it (a signed-in admin, by same-origin POST) is decided by the route before it
 * gets here, exactly as for TrueNAS changes.
 */
import type { Readable } from 'node:stream';
import { baseName, parentPath } from '../files.ts';
import { audit, auditStatus, AuditUnavailable, type AuditEntry } from './audit.ts';
import { type Conflict, FileError, type FileStore } from './files.ts';
import type { Actor } from './writer.ts';

function record(entry: Omit<AuditEntry, 'at'>): void {
	try {
		audit(entry);
	} catch (err) {
		if (!(err instanceof AuditUnavailable)) throw err;
	}
}

/** "3 items in /minivault/media (a.txt, b.txt, c.txt)", short enough for a log line. */
export function describeItems(paths: string[]): string {
	if (paths.length === 1) return paths[0]!;
	const dir = parentPath(paths[0]!);
	const shown = paths.slice(0, 4).map(baseName).join(', ');
	return `${paths.length} items in ${dir} (${shown}${paths.length > 4 ? ', …' : ''})`.slice(0, 400);
}

export class FileOps {
	readonly #store: FileStore;
	/** The server whose datasets these files are (put on every audit entry); none for the primary server. */
	readonly #server: Pick<AuditEntry, 'server'>;

	constructor(store: FileStore, server?: string) {
		this.#store = store;
		this.#server = server ? { server } : {};
	}

	get store(): FileStore {
		return this.#store;
	}

	async #run<T>(actor: Actor, method: string, action: string, target: string, fn: () => Promise<T>): Promise<T> {
		const base = { user: actor, method, action, target, ...this.#server };
		const log = auditStatus();
		if (log.error) {
			record({ ...base, outcome: 'refused', error: `audit log can't be written (${log.error})` });
			throw new FileError(500, `Not changed: the audit log can't be written (${log.error}).`);
		}
		try {
			audit({ ...base, outcome: 'requested' });
		} catch (err) {
			if (err instanceof AuditUnavailable) throw new FileError(500, `Not changed: ${err.message}`);
			throw err;
		}
		try {
			const result = await fn();
			record({ ...base, outcome: 'ok' });
			return result;
		} catch (err) {
			record({ ...base, outcome: 'failed', error: (err as Error).message });
			throw err;
		}
	}

	mkdir(actor: Actor, parent: string, name: string) {
		return this.#run(actor, 'files.mkdir', 'make folder', `${parent === '/' ? '' : parent}/${name}`, () => this.#store.mkdir(parent, name));
	}

	rename(actor: Actor, path: string, name: string) {
		return this.#run(actor, 'files.rename', 'rename', `${path} to ${name}`, () => this.#store.rename(path, name));
	}

	move(actor: Actor, paths: string[], dest: string, conflict: Conflict) {
		return this.#run(actor, 'files.move', 'move', `${describeItems(paths)} to ${dest}`, () => this.#store.move(paths, dest, conflict));
	}

	copy(actor: Actor, paths: string[], dest: string, conflict: Conflict) {
		return this.#run(actor, 'files.copy', 'copy', `${describeItems(paths)} to ${dest}`, () => this.#store.copy(paths, dest, conflict));
	}

	remove(actor: Actor, paths: string[]) {
		return this.#run(actor, 'files.delete', 'delete', describeItems(paths), () => this.#store.remove(paths));
	}

	upload(actor: Actor, dest: string, name: string, body: Readable, conflict: Conflict, signal?: AbortSignal) {
		return this.#run(actor, 'files.upload', 'upload', `${dest === '/' ? '' : dest}/${name}`, () => this.#store.upload(dest, name, body, conflict, signal));
	}

	#previewed = new Map<string, number>();

	/**
	 * Looking at a file in the preview pane shows its contents, so it is recorded too, but once per
	 * person and file every ten minutes: a player asks for many ranges and arrowing through a folder
	 * would otherwise fill the log.
	 */
	notePreview(actor: Actor, path: string): void {
		const key = `${actor.id}\u0000${path}`;
		const now = Date.now();
		if (now - (this.#previewed.get(key) ?? 0) < 10 * 60_000) return;
		this.#previewed.set(key, now);
		if (this.#previewed.size > 5000) for (const [k, at] of this.#previewed) if (now - at > 10 * 60_000) this.#previewed.delete(k);
		record({ user: actor, method: 'files.preview', action: 'preview', target: path, outcome: 'ok', ...this.#server });
	}

	/** A download is a read, so it never blocks on the audit log; it is recorded when it can be. */
	noteDownload(actor: Actor, path: string): void {
		record({ user: actor, method: 'files.download', action: 'download', target: path, outcome: 'ok', ...this.#server });
	}
}
