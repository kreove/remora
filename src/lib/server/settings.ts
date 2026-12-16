/**
 * Remora's own settings, kept in one small JSON file (REMORA_SETTINGS_FILE, on the persistent volume): the list of datasets the Files page
 * may change (see lib/writable.ts) and, since 0.55.0, the folder of installation images (.iso) on the server that a virtual machine's CD-ROM may be picked from.
 *
 * - First start (no file): the list is the seed (REMORA_FILES_WRITABLE_SEED) and the file is written. After that the
 *   file is the truth and the seed is ignored.
 * - A file that can't be read or understood means nothing is writable (the safe answer) until it is fixed; Remora
 *   says so on the page and never overwrites it by itself.
 * - Every change is audited the way a TrueNAS write is: `requested` first, refused if the audit log can't be written,
 *   then `ok` or `failed`. The file is replaced atomically.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseRules, parseSeed, type WritableRule } from '../writable.ts';
import { isoFolderProblem } from '../iso-folder.ts';
import { audit, AuditUnavailable } from './audit.ts';
import type { Actor } from './writer.ts';

export class SettingsError extends Error {
	override name = 'SettingsError';
}

interface FileShape {
	version: 1;
	writable: WritableRule[];
	/** A folder under /mnt on the TrueNAS server holding .iso files; absent: none chosen. */
	isoFolder?: string;
}

/** "added vault/media (with the datasets below)", "removed minivault/downloads": for the audit log. */
export function describeWritableChange(before: readonly WritableRule[], after: readonly WritableRule[]): string {
	const was = new Map(before.map((r) => [r.dataset, r.children]));
	const now = new Map(after.map((r) => [r.dataset, r.children]));
	const say = (d: string, children: boolean) => `${d}${children ? ' (with the datasets below)' : ''}`;
	const out: string[] = [];
	for (const [d, c] of now) {
		if (!was.has(d)) out.push(`added ${say(d, c)}`);
		else if (was.get(d) !== c) out.push(`changed ${say(d, c)}`);
	}
	for (const d of was.keys()) if (!now.has(d)) out.push(`removed ${d}`);
	return out.length ? `writable datasets: ${out.join(', ')}` : 'writable datasets: no change';
}

export class SettingsStore {
	readonly file: string;
	#writable: WritableRule[] = [];
	#isoFolder: string | null = null;
	#problem: string | null = null;
	#chain: Promise<unknown> = Promise.resolve();
	/** The server whose writable list this is (put on the audit entries); none for the primary server. */
	readonly #server: string | undefined;

	private constructor(file: string, server?: string) {
		this.file = file;
		this.#server = server;
	}

	static async open(file: string, seed: string | undefined, log: (message: string) => void = () => {}, server?: string): Promise<SettingsStore> {
		const store = new SettingsStore(path.resolve(file), server);
		let text: string | null = null;
		try {
			text = await readFile(store.file, 'utf8');
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
				store.#problem = `The settings file can't be read (${(err as Error).message}), so nothing is writable until it is fixed.`;
				log(store.#problem);
				return store;
			}
		}
		if (text === null) {
			try {
				store.#writable = parseSeed(seed);
			} catch (err) {
				store.#writable = [];
				log(`REMORA_FILES_WRITABLE_SEED is not usable (${(err as Error).message}); starting with nothing writable.`);
			}
			try {
				await store.#persist(store.#writable);
				log(`settings file created at ${store.file} with ${store.#writable.length} writable dataset(s) from the seed`);
			} catch (err) {
				store.#problem = `The settings file can't be created (${(err as Error).message}); changes will be refused until it can.`;
				log(store.#problem);
			}
			return store;
		}
		try {
			const raw = JSON.parse(text) as Partial<FileShape>;
			if (raw.version !== 1) throw new Error('unknown version');
			store.#writable = parseRules(raw.writable);
			if (typeof raw.isoFolder === 'string' && !isoFolderProblem(raw.isoFolder)) store.#isoFolder = raw.isoFolder;
		} catch (err) {
			store.#writable = [];
			store.#problem = `The settings file isn't valid (${(err as Error).message}), so nothing is writable until it is fixed.`;
			log(store.#problem);
		}
		return store;
	}

	get writable(): readonly WritableRule[] {
		return this.#writable;
	}

	/** The folder of installation images on the server (a path under /mnt), or null. */
	get isoFolder(): string | null {
		return this.#isoFolder;
	}

	/** Set when the file couldn't be used; changes are refused while it is. */
	get problem(): string | null {
		return this.#problem;
	}

	async #persist(rules: readonly WritableRule[], isoFolder: string | null = this.#isoFolder): Promise<void> {
		const body: FileShape = { version: 1, writable: [...rules], ...(isoFolder ? { isoFolder } : {}) };
		await mkdir(path.dirname(this.file), { recursive: true });
		const tmp = `${this.file}.${process.pid}.tmp`;
		await writeFile(tmp, JSON.stringify(body, null, 2) + '\n', { mode: 0o600 });
		await rename(tmp, this.file);
	}

	/** Replaces the writable list. Audited; refused if the audit log or the file can't be written. */
	setWritable(actor: Actor, next: readonly WritableRule[]): Promise<void> {
		const run = this.#chain.then(async () => {
			if (this.#problem) throw new SettingsError(`Not changed: ${this.#problem}`);
			const target = describeWritableChange(this.#writable, next);
			const base = { user: actor, method: 'remora.settings', action: 'change writable datasets', target, ...(this.#server ? { server: this.#server } : {}) };
			try {
				audit({ ...base, outcome: 'requested' });
			} catch (err) {
				if (err instanceof AuditUnavailable) throw new SettingsError(`Not changed: ${err.message}`);
				throw err;
			}
			try {
				await this.#persist(next);
			} catch (err) {
				try {
					audit({ ...base, outcome: 'failed', error: (err as Error).message });
				} catch {
					// the entry is still on stdout
				}
				throw new SettingsError(`Not changed: the settings file can't be written (${(err as Error).message}).`);
			}
			this.#writable = [...next];
			try {
				audit({ ...base, outcome: 'ok' });
			} catch {
				// still on stdout; the change is made
			}
		});
		this.#chain = run.catch(() => {});
		return run;
	}

	/** Chooses the folder of installation images (null: none). Audited; refused if the audit log or the file can't be written. */
	setIsoFolder(actor: Actor, next: string | null): Promise<void> {
		const run = this.#chain.then(async () => {
			if (this.#problem) throw new SettingsError(`Not changed: ${this.#problem}`);
			if (next !== null) {
				const bad = isoFolderProblem(next);
				if (bad) throw new SettingsError(`Not changed: ${bad}`);
			}
			const target = next ? `ISO folder: ${next}` : 'ISO folder: none';
			const base = { user: actor, method: 'remora.settings', action: 'change the ISO folder', target, ...(this.#server ? { server: this.#server } : {}) };
			try {
				audit({ ...base, outcome: 'requested' });
			} catch (err) {
				if (err instanceof AuditUnavailable) throw new SettingsError(`Not changed: ${err.message}`);
				throw err;
			}
			try {
				await this.#persist(this.#writable, next);
			} catch (err) {
				try {
					audit({ ...base, outcome: 'failed', error: (err as Error).message });
				} catch {
					// the entry is still on stdout
				}
				throw new SettingsError(`Not changed: the settings file can't be written (${(err as Error).message}).`);
			}
			this.#isoFolder = next;
			try {
				audit({ ...base, outcome: 'ok' });
			} catch {
				// still on stdout; the change is made
			}
		});
		this.#chain = run.catch(() => {});
		return run;
	}
}
