/**
 * Where the notification settings live (REMORA_NOTIFY_FILE, on the persistent volume, mode 0600): the settings, the SMTP
 * password, and which conditions have already been reported (so a restart does not repeat them).
 *
 * The password is write-only: it can be set or cleared, never read back out of this file by the page. Every change is audited the
 * way a TrueNAS write is (`requested` first, refused if the audit log can't be written, then `ok` or `failed`); the audit target
 * names what changed ("password changed"), never a value.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_CONFIG, parseConfig, WEEKDAYS, type NotifyConfig } from '../notify.ts';
import { audit, AuditUnavailable } from './audit.ts';
import type { Actor } from './writer.ts';

export class NotifyError extends Error {
	override name = 'NotifyError';
}

export interface ActiveCondition {
	level: 'warn' | 'bad';
	title: string;
	/** Epoch ms it was first reported (or first seen, for what was there when notifications were switched on). */
	since: number;
}

interface FileShape {
	version: 1;
	config: NotifyConfig;
	password: string | null;
	active: Record<string, ActiveCondition>;
	/** False until the first check after notifications were switched on: what is wrong then is recorded, not mailed. */
	baselined: boolean;
	/** When the last weekly summary was due (epoch ms), so a restart does not send it twice. */
	lastWeekly: number | null;
}

export type PasswordChange = { set: string } | { clear: true } | null;

/** What a settings change did, in words, for the audit log. Names fields, never values of secrets. */
export function describeChange(before: NotifyConfig, after: NotifyConfig, password: PasswordChange): string {
	const out: string[] = [];
	if (before.enabled !== after.enabled) out.push(after.enabled ? 'switched on' : 'switched off');
	if (before.host !== after.host || before.port !== after.port || before.security !== after.security) out.push(`server ${after.host || '(none)'}:${after.port} ${after.security}`);
	if (before.username !== after.username) out.push('user name');
	if (before.from !== after.from) out.push(`from ${after.from || '(none)'}`);
	if (JSON.stringify(before.to) !== JSON.stringify(after.to)) out.push(`${after.to.length} recipient${after.to.length === 1 ? '' : 's'}`);
	if (JSON.stringify(before.events) !== JSON.stringify(after.events) || before.minAlertLevel !== after.minAlertLevel) out.push('what to report');
	if (before.tellWhenCleared !== after.tellWhenCleared) out.push('cleared messages');
	if (JSON.stringify(before.weekly) !== JSON.stringify(after.weekly)) out.push(after.weekly.enabled ? `weekly summary on ${WEEKDAYS[after.weekly.day] ?? '?'} at ${after.weekly.hour}:00 (${after.weekly.timezone})` : 'weekly summary off');
	if (password && 'set' in password) out.push('password changed');
	if (password && 'clear' in password) out.push('password removed');
	return `email notifications: ${out.length ? out.join(', ') : 'no change'}`;
}

export class NotifyStore {
	readonly file: string;
	#config: NotifyConfig = DEFAULT_CONFIG;
	#password: string | null = null;
	#active: Record<string, ActiveCondition> = {};
	#baselined = false;
	#lastWeekly: number | null = null;
	#problem: string | null = null;
	#chain: Promise<unknown> = Promise.resolve();

	private constructor(file: string) {
		this.file = file;
	}

	static async open(file: string, log: (message: string) => void = () => {}): Promise<NotifyStore> {
		const store = new NotifyStore(path.resolve(file));
		let text: string;
		try {
			text = await readFile(store.file, 'utf8');
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') return store;
			store.#problem = `The notification settings can't be read (${(err as Error).message}); nothing is sent until that is fixed.`;
			log(store.#problem);
			return store;
		}
		try {
			const raw = JSON.parse(text) as Partial<FileShape>;
			if (raw.version !== 1) throw new Error('unknown version');
			const { config, problems } = parseConfig(raw.config, false);
			if (problems.length && config.enabled) throw new Error(problems[0]);
			store.#config = config;
			store.#password = typeof raw.password === 'string' && raw.password ? raw.password : null;
			const active = raw.active && typeof raw.active === 'object' ? raw.active : {};
			for (const [k, v] of Object.entries(active)) {
				if (v && (v.level === 'warn' || v.level === 'bad') && typeof v.title === 'string' && typeof v.since === 'number') store.#active[k] = v;
			}
			store.#baselined = raw.baselined === true;
			store.#lastWeekly = typeof raw.lastWeekly === 'number' && Number.isFinite(raw.lastWeekly) ? raw.lastWeekly : null;
		} catch (err) {
			store.#problem = `The notification settings file isn't valid (${(err as Error).message}); nothing is sent until it is fixed or removed.`;
			log(store.#problem);
		}
		return store;
	}

	get config(): NotifyConfig {
		return this.#config;
	}
	get passwordSet(): boolean {
		return this.#password !== null;
	}
	/** For the mailer only. Never put this in a response. */
	get secret(): string | null {
		return this.#password;
	}
	get problem(): string | null {
		return this.#problem;
	}
	get active(): Readonly<Record<string, ActiveCondition>> {
		return this.#active;
	}
	get baselined(): boolean {
		return this.#baselined;
	}
	get lastWeekly(): number | null {
		return this.#lastWeekly;
	}

	/** Records that the weekly summary due at `slot` has been sent. Never throws. */
	markWeekly(slot: number): Promise<void> {
		const run = this.#chain.then(async () => {
			if (this.#problem) return;
			this.#lastWeekly = slot;
			try {
				await this.#persist();
			} catch {
				// the next change tries again
			}
		});
		this.#chain = run.catch(() => {});
		return run.catch(() => {});
	}

	async #persist(): Promise<void> {
		const body: FileShape = { version: 1, config: this.#config, password: this.#password, active: this.#active, baselined: this.#baselined, lastWeekly: this.#lastWeekly };
		await mkdir(path.dirname(this.file), { recursive: true });
		const tmp = `${this.file}.${process.pid}.tmp`;
		await writeFile(tmp, JSON.stringify(body, null, 2) + '\n', { mode: 0o600 });
		await rename(tmp, this.file);
	}

	/** Records which conditions have been reported. Not audited (it is bookkeeping, not a setting). Never throws. */
	recordActive(active: Record<string, ActiveCondition>, baselined = true): Promise<void> {
		const run = this.#chain.then(async () => {
			if (this.#problem) return;
			this.#active = active;
			this.#baselined = baselined;
			try {
				await this.#persist();
			} catch {
				// The next change tries again; at worst a restart reports a condition twice.
			}
		});
		this.#chain = run.catch(() => {});
		return run.catch(() => {});
	}

	/** Replaces the settings (and the password, when asked to). Audited; refused if the audit log or the file can't be written. */
	save(actor: Actor, next: NotifyConfig, password: PasswordChange): Promise<void> {
		const run = this.#chain.then(async () => {
			if (this.#problem) throw new NotifyError(`Not changed: ${this.#problem}`);
			const base = { user: actor, method: 'remora.settings', action: 'change email notifications', target: describeChange(this.#config, next, password) };
			try {
				audit({ ...base, outcome: 'requested' });
			} catch (err) {
				if (err instanceof AuditUnavailable) throw new NotifyError(`Not changed: ${err.message}`);
				throw err;
			}
			const before = { config: this.#config, password: this.#password, active: this.#active, baselined: this.#baselined, lastWeekly: this.#lastWeekly };
			this.#config = next;
			if (password && 'set' in password) this.#password = password.set;
			if (password && 'clear' in password) this.#password = null;
			// Switching on, or adding something to report: what is wrong already is recorded at the next check, not mailed.
			const turnedOn = (!before.config.enabled && next.enabled) || (Object.keys(next.events) as Array<keyof NotifyConfig['events']>).some((k) => next.events[k] && !before.config.events[k]);
			// switching the weekly summary on starts counting from now: the slot that has just passed is not sent late
			if (!before.config.weekly.enabled && next.weekly.enabled) this.#lastWeekly = Date.now();
			if (turnedOn) {
				this.#baselined = false;
				this.#active = {};
			}
			try {
				await this.#persist();
			} catch (err) {
				this.#config = before.config;
				this.#password = before.password;
				this.#active = before.active;
				this.#baselined = before.baselined;
				this.#lastWeekly = before.lastWeekly;
				try {
					audit({ ...base, outcome: 'failed', error: (err as Error).message });
				} catch {
					// still on stdout
				}
				throw new NotifyError(`Not changed: the settings file can't be written (${(err as Error).message}).`);
			}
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
