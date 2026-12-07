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
import { PRIMARY_ID } from '../servers.ts';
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

/** What the watcher remembers about one server. */
interface ServerState {
	active: Record<string, ActiveCondition>;
	/** False until the first check after notifications were switched on: what is wrong then is recorded, not mailed. */
	baselined: boolean;
	/** When the last weekly summary was due (epoch ms), so a restart does not send it twice. */
	lastWeekly: number | null;
}

/** Version 1 kept one server's state at the top; version 2 keeps it per server. */
interface FileShape {
	version: 2;
	config: NotifyConfig;
	password: string | null;
	servers: Record<string, ServerState>;
}

/** What the watcher of one server needs from the store: the shared settings and that server's own memory. */
export interface NotifyState {
	readonly config: NotifyConfig;
	/** For the mailer only. */
	readonly secret: string | null;
	readonly problem: string | null;
	readonly active: Readonly<Record<string, ActiveCondition>>;
	readonly baselined: boolean;
	readonly lastWeekly: number | null;
	recordActive(active: Record<string, ActiveCondition>, baselined?: boolean): Promise<void>;
	markWeekly(slot: number): Promise<void>;
}

const emptyState = (): ServerState => ({ active: {}, baselined: false, lastWeekly: null });
const cloneStates = (s: Record<string, ServerState>): Record<string, ServerState> => JSON.parse(JSON.stringify(s)) as Record<string, ServerState>;

function readState(raw: unknown): ServerState {
	const r = raw && typeof raw === 'object' ? (raw as Partial<ServerState>) : {};
	const state = emptyState();
	const active = r.active && typeof r.active === 'object' ? r.active : {};
	for (const [k, v] of Object.entries(active)) {
		if (v && (v.level === 'warn' || v.level === 'bad') && typeof v.title === 'string' && typeof v.since === 'number') state.active[k] = v;
	}
	state.baselined = r.baselined === true;
	state.lastWeekly = typeof r.lastWeekly === 'number' && Number.isFinite(r.lastWeekly) ? r.lastWeekly : null;
	return state;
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

export class NotifyStore implements NotifyState {
	readonly file: string;
	#config: NotifyConfig = DEFAULT_CONFIG;
	#password: string | null = null;
	#states: Record<string, ServerState> = {};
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
			const raw = JSON.parse(text) as { version?: number; config?: unknown; password?: unknown; servers?: unknown } & Partial<ServerState>;
			if (raw.version !== 1 && raw.version !== 2) throw new Error('unknown version');
			const { config, problems } = parseConfig(raw.config, false);
			if (problems.length && config.enabled) throw new Error(problems[0]);
			store.#config = config;
			store.#password = typeof raw.password === 'string' && raw.password ? raw.password : null;
			if (raw.version === 1) store.#states[PRIMARY_ID] = readState(raw);
			else for (const [id, st] of Object.entries(raw.servers && typeof raw.servers === 'object' ? (raw.servers as Record<string, unknown>) : {})) store.#states[id] = readState(st);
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
	/** The primary server's memory (the watcher of the server from the environment uses this store as it is). */
	get active(): Readonly<Record<string, ActiveCondition>> {
		return this.#state(PRIMARY_ID).active;
	}
	get baselined(): boolean {
		return this.#state(PRIMARY_ID).baselined;
	}
	get lastWeekly(): number | null {
		return this.#state(PRIMARY_ID).lastWeekly;
	}

	#state(id: string): ServerState {
		return this.#states[id] ?? emptyState();
	}

	/** The same store as one server's watcher sees it: the shared settings, and that server's own memory of what was reported. */
	forServer(id: string): NotifyState {
		const self = this;
		return {
			get config() {
				return self.#config;
			},
			get secret() {
				return self.#password;
			},
			get problem() {
				return self.#problem;
			},
			get active() {
				return self.#state(id).active;
			},
			get baselined() {
				return self.#state(id).baselined;
			},
			get lastWeekly() {
				return self.#state(id).lastWeekly;
			},
			recordActive: (active, baselined = true) => self.#recordActive(id, active, baselined),
			markWeekly: (slot) => self.#markWeekly(id, slot)
		};
	}

	/** Forgets what was remembered about a server that has been removed. Never throws. */
	forget(id: string): Promise<void> {
		const run = this.#chain.then(async () => {
			if (this.#problem || !(id in this.#states)) return;
			delete this.#states[id];
			try {
				await this.#persist();
			} catch {
				// the next change tries again
			}
		});
		this.#chain = run.catch(() => {});
		return run.catch(() => {});
	}

	/** Records that the weekly summary due at `slot` has been sent. Never throws. */
	markWeekly(slot: number): Promise<void> {
		return this.#markWeekly(PRIMARY_ID, slot);
	}

	#markWeekly(id: string, slot: number): Promise<void> {
		const run = this.#chain.then(async () => {
			if (this.#problem) return;
			this.#states[id] = { ...this.#state(id), lastWeekly: slot };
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
		const body: FileShape = { version: 2, config: this.#config, password: this.#password, servers: this.#states };
		await mkdir(path.dirname(this.file), { recursive: true });
		const tmp = `${this.file}.${process.pid}.tmp`;
		await writeFile(tmp, JSON.stringify(body, null, 2) + '\n', { mode: 0o600 });
		await rename(tmp, this.file);
	}

	/** Records which conditions have been reported on the primary server. Not audited (it is bookkeeping, not a setting). Never throws. */
	recordActive(active: Record<string, ActiveCondition>, baselined = true): Promise<void> {
		return this.#recordActive(PRIMARY_ID, active, baselined);
	}

	#recordActive(id: string, active: Record<string, ActiveCondition>, baselined: boolean): Promise<void> {
		const run = this.#chain.then(async () => {
			if (this.#problem) return;
			this.#states[id] = { ...this.#state(id), active, baselined };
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
			const before = { config: this.#config, password: this.#password, states: cloneStates(this.#states) };
			this.#config = next;
			if (password && 'set' in password) this.#password = password.set;
			if (password && 'clear' in password) this.#password = null;
			// Switching on, or adding something to report: what is wrong already is recorded at the next check, not mailed.
			const turnedOn = (!before.config.enabled && next.enabled) || (Object.keys(next.events) as Array<keyof NotifyConfig['events']>).some((k) => next.events[k] && !before.config.events[k]);
			// switching the weekly summary on starts counting from now: the slot that has just passed is not sent late
			// (for every server: the settings are shared)
			const ids = new Set([...Object.keys(this.#states), PRIMARY_ID]);
			if (!before.config.weekly.enabled && next.weekly.enabled) for (const id of ids) this.#states[id] = { ...this.#state(id), lastWeekly: Date.now() };
			if (turnedOn) for (const id of ids) this.#states[id] = { ...this.#state(id), baselined: false, active: {} };
			try {
				await this.#persist();
			} catch (err) {
				this.#config = before.config;
				this.#password = before.password;
				this.#states = before.states;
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
