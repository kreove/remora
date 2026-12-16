/**
 * The VNC passwords people chose to save so a console opens without asking (user's OK 2026-12-16: "save the console password in the machine
 * settings"). One file on the persistent volume (mode 0600, written through a temporary file), next to the servers file: `console-passwords.json`
 * (or REMORA_CONSOLE_FILE). A saved password is **write-only**: it can be saved or removed, and the page only learns whether one exists; it is
 * never sent to the browser. Remora itself uses it to log in to the display on the server's side (rfb-auth.ts), so the browser never holds it
 * either. Remora cannot check it against TrueNAS when it is saved (TrueNAS shows a display's password only as stars): a wrong one is found when
 * a console is opened, and the person is told. Every change is audited the way the other settings are (`requested` first, refused if the audit
 * log can't be written); the audit target names the virtual machine, never the password.
 */
import { randomInt } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PRIMARY_ID } from '../servers.ts';
import { displayPasswordProblem } from '../vm-edit.ts';
import { audit, AuditUnavailable } from './audit.ts';
import type { Actor } from './writer.ts';

export class ConsolePasswordError extends Error {
	override name = 'ConsolePasswordError';
}

interface Entry {
	name: string;
	password: string;
}

export class ConsolePasswords {
	readonly file: string;
	#entries: Record<string, Entry> = {};
	#problem: string | null = null;
	#chain: Promise<unknown> = Promise.resolve();

	private constructor(file: string) {
		this.file = file;
	}

	static async open(file: string, log: (message: string) => void = () => {}): Promise<ConsolePasswords> {
		const store = new ConsolePasswords(path.resolve(file));
		let text: string;
		try {
			text = await readFile(store.file, 'utf8');
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') return store;
			store.#problem = `The saved console passwords can't be read (${(err as Error).message}).`;
			log(store.#problem);
			return store;
		}
		try {
			const raw = JSON.parse(text) as { version?: number; entries?: unknown };
			if (raw.version !== 1 || !raw.entries || typeof raw.entries !== 'object') throw new Error('unknown version');
			for (const [k, v] of Object.entries(raw.entries as Record<string, unknown>)) {
				const e = v as Partial<Entry> | null;
				if (e && typeof e.password === 'string' && e.password && typeof e.name === 'string') store.#entries[k] = { name: e.name, password: e.password };
			}
		} catch (err) {
			store.#problem = `The saved console passwords file isn't valid (${(err as Error).message}); none is used until it is fixed or removed.`;
			log(store.#problem);
		}
		return store;
	}

	static key(server: string, vmId: number): string {
		return `${server}:${vmId}`;
	}

	get problem(): string | null {
		return this.#problem;
	}

	has(server: string, vmId: number): boolean {
		return !this.#problem && !!this.#entries[ConsolePasswords.key(server, vmId)];
	}

	/** For the console tunnel only. Never put this in a response. */
	secret(server: string, vmId: number): string | null {
		return this.#problem ? null : (this.#entries[ConsolePasswords.key(server, vmId)]?.password ?? null);
	}

	async #persist(): Promise<void> {
		await mkdir(path.dirname(this.file), { recursive: true });
		const tmp = `${this.file}.tmp`;
		await writeFile(tmp, JSON.stringify({ version: 1, entries: this.#entries }), { mode: 0o600 });
		await rename(tmp, this.file);
	}

	/** Saves (or replaces) the password of one VM. Audited; refused if the audit log or the file can't be written. */
	save(actor: Actor, server: string, vm: { id: number; name: string }, password: string): Promise<void> {
		const bad = displayPasswordProblem(password);
		if (bad) return Promise.reject(new ConsolePasswordError(bad));
		return this.#change(actor, server, vm, `save the console password of virtual machine ${vm.name}`, (e) => {
			e[ConsolePasswords.key(server, vm.id)] = { name: vm.name, password };
		});
	}

	/** Removes it. Removing what is not there is not an error. */
	remove(actor: Actor, server: string, vm: { id: number; name: string }): Promise<void> {
		return this.#change(actor, server, vm, `remove the saved console password of virtual machine ${vm.name}`, (e) => {
			delete e[ConsolePasswords.key(server, vm.id)];
		});
	}

	#change(actor: Actor, server: string, vm: { id: number; name: string }, target: string, apply: (e: Record<string, Entry>) => void): Promise<void> {
		const run = this.#chain.then(async () => {
			if (this.#problem) throw new ConsolePasswordError(`Not changed: ${this.#problem}`);
			const base = { user: actor, method: 'remora.settings', action: 'change saved console passwords', target, ...(server === PRIMARY_ID ? {} : { server }) };
			try {
				audit({ ...base, outcome: 'requested' });
			} catch (err) {
				if (err instanceof AuditUnavailable) throw new ConsolePasswordError(`Not changed: ${err.message}`);
				throw err;
			}
			const before = this.#entries;
			const next = { ...before };
			apply(next);
			this.#entries = next;
			try {
				await this.#persist();
			} catch (err) {
				this.#entries = before;
				try {
					audit({ ...base, outcome: 'failed', error: (err as Error).message });
				} catch {
					/* still on stdout */
				}
				throw new ConsolePasswordError(`Not changed: the file can't be written (${(err as Error).message}).`);
			}
			try {
				audit({ ...base, outcome: 'ok' });
			} catch {
				/* the change is made */
			}
		});
		this.#chain = run.catch(() => {});
		return run;
	}
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/**
 * A password Remora chooses for a display. VNC only looks at the first eight characters, so it is exactly eight, drawn from 55 letters and digits
 * (no look-alikes) with the system's random number generator: about 46 bits, which is all a VNC password can hold.
 */
export function generateDisplayPassword(): string {
	let out = '';
	for (let i = 0; i < 8; i++) out += ALPHABET[randomInt(ALPHABET.length)];
	return out;
}
