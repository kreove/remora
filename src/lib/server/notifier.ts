/**
 * Watches for things worth an email and sends one when they appear (and, if asked, when they are gone). Every minute it works
 * out the conditions that exist right now (`conditionsOf`) and compares them with what has already been reported.
 *
 * - **Debounced:** a condition must be there on two checks in a row before it is mailed, and gone on two before "cleared" is, so a
 *   service that restarts or a flapping alert does not send a message each time.
 * - **No flood on switch-on:** the first check after notifications are switched on (or a new kind of event is added) only records
 *   what is already wrong. Only what appears afterwards is mailed.
 * - **Reported once:** a condition is mailed when it appears, again if it gets worse (amber to red), and once more when it clears.
 *   What has been reported survives a restart (the store keeps it).
 * - **A failed send is retried** (at most every 10 minutes) and nothing is marked as reported until a send worked.
 * - A service Remora itself was told to stop is not reported (`expectStopped`).
 */
import { capacityNotices } from '../capacity.ts';
import { alertMessage } from '../format.ts';
import { levelAtLeast, levelTone, type Condition, type NotifyConfig, type NotifyLogEntry, type NotifyStatus } from '../notify.ts';
import type { ActiveCondition, NotifyStore } from './notify-store.ts';
import type { Message, Send } from './notify-mail.ts';

export interface PoolLike {
	name?: unknown;
	status?: unknown;
	healthy?: unknown;
	size?: unknown;
	allocated?: unknown;
	free?: unknown;
	usable_left?: unknown;
}
export interface AlertLike {
	uuid?: unknown;
	id?: unknown;
	level?: unknown;
	dismissed?: unknown;
	formatted?: string | null;
	text?: string | null;
	klass?: unknown;
}
export interface ServiceLike {
	name: string;
	label: string;
	running: boolean;
	tone: string;
	note: string | null;
}

export interface Sources {
	/** False while TrueNAS can't be reached: nothing is concluded from an empty list then. */
	ready(): boolean;
	host(): string;
	pools(): PoolLike[];
	alerts(): AlertLike[];
	services(): Promise<ServiceLike[]>;
}

const PROBLEM_STATUS = new Set(['FAULTED', 'UNAVAIL', 'OFFLINE', 'REMOVED']);

/** The conditions that exist now, for the kinds switched on. `services` is null when they could not be read this time. */
export function conditionsOf(config: NotifyConfig, input: { pools: PoolLike[]; alerts: AlertLike[]; services: ServiceLike[] | null }, expectedStops: ReadonlySet<string> = new Set()): Condition[] {
	const out: Condition[] = [];
	if (config.events.space) {
		for (const n of capacityNotices(input.pools)) out.push({ key: `space:${n.pool}`, kind: 'space', level: n.tone, title: n.text.split('.')[0]!, text: `${n.text} ${n.advice}` });
	}
	if (config.events.health) {
		for (const p of input.pools) {
			const name = typeof p.name === 'string' ? p.name : null;
			if (!name) continue;
			const status = typeof p.status === 'string' ? p.status : '';
			if (status && status !== 'ONLINE') {
				out.push({ key: `health:${name}`, kind: 'health', level: PROBLEM_STATUS.has(status) ? 'bad' : 'warn', title: `Pool ${name} is ${status.toLowerCase()}`, text: `TrueNAS reports pool ${name} as ${status}. Check the ZFS page and TrueNAS for which disk is affected.` });
			} else if (p.healthy === false) {
				out.push({ key: `health:${name}`, kind: 'health', level: 'warn', title: `Pool ${name} is not healthy`, text: `TrueNAS reports pool ${name} as not healthy although it is online. Check the ZFS page.` });
			}
		}
	}
	if (config.events.alerts) {
		for (const a of input.alerts) {
			if (a.dismissed || !levelAtLeast(a.level, config.minAlertLevel)) continue;
			const id = a.uuid ?? a.id;
			if (id === undefined || id === null) continue;
			const message = alertMessage(a).trim() || String(a.klass ?? 'alert');
			out.push({ key: `alert:${String(id)}`, kind: 'alerts', level: levelTone(a.level), title: `TrueNAS alert (${String(a.level).toLowerCase()}): ${message.length > 90 ? `${message.slice(0, 87)}…` : message}`, text: message });
		}
	}
	if (config.events.services && input.services) {
		for (const s of input.services) {
			if (s.running || s.tone !== 'bad' || expectedStops.has(s.name)) continue;
			out.push({ key: `service:${s.name}`, kind: 'services', level: 'bad', title: `${s.label} is not running`, text: `${s.label} is stopped. ${s.note ?? ''}`.trim() });
		}
	}
	return out;
}

interface Pending {
	/** Checks in a row it has been seen (new conditions) or missing (cleared ones). */
	count: number;
	level: 'warn' | 'bad';
}

const REQUIRED_CHECKS = 2;
const RETRY_MS = 10 * 60_000;
const LOG_KEEP = 20;

export interface NotifierOptions {
	store: NotifyStore;
	sources: Sources;
	send: Send;
	now?: () => number;
	log?: (message: string) => void;
}

export class Notifier {
	readonly #o: NotifierOptions;
	#seen = new Map<string, Pending>();
	#gone = new Map<string, Pending>();
	#expected = new Set<string>();
	#entries: NotifyLogEntry[] = [];
	#lastCheck: number | null = null;
	#retryAt = 0;
	#timer: ReturnType<typeof setInterval> | null = null;
	#running = false;

	constructor(options: NotifierOptions) {
		this.#o = options;
	}

	start(everyMs = 60_000): void {
		if (this.#timer) return;
		this.#timer = setInterval(() => void this.check(), everyMs);
		this.#timer.unref();
		setTimeout(() => void this.check(), 20_000).unref();
	}

	stop(): void {
		if (this.#timer) clearInterval(this.#timer);
		this.#timer = null;
	}

	/** Remora has just been asked to stop this service; do not report it as stopped by itself. */
	expectStopped(service: string): void {
		this.#expected.add(service);
	}

	status(): NotifyStatus {
		return { active: Object.keys(this.#o.store.active).length, lastCheck: this.#lastCheck, log: [...this.#entries].reverse() };
	}

	#note(entry: NotifyLogEntry): void {
		this.#entries.push(entry);
		if (this.#entries.length > LOG_KEEP) this.#entries.shift();
	}

	/** Sends a test message with the current settings, or the ones given. Throws with TrueNAS-free, password-free text. */
	async sendTest(config: NotifyConfig = this.#o.store.config, password: string | null = this.#o.store.secret): Promise<void> {
		const subject = `[Remora] Test message from ${this.#o.sources.host()}`;
		try {
			await this.#o.send(config, password, { subject, text: 'This is a test message from Remora. If you can read it, email notifications reach you.\n' });
			this.#note({ at: this.#now(), outcome: 'sent', subject, error: null });
		} catch (err) {
			this.#note({ at: this.#now(), outcome: 'failed', subject, error: (err as Error).message });
			throw err;
		}
	}

	#now(): number {
		return this.#o.now ? this.#o.now() : Date.now();
	}

	/** One check. Safe to call at any time; overlapping calls are skipped. Never throws. */
	async check(): Promise<void> {
		if (this.#running) return;
		this.#running = true;
		try {
			await this.#check();
		} catch (err) {
			this.#o.log?.(`notifications: check failed: ${(err as Error).message}`);
		} finally {
			this.#running = false;
		}
	}

	async #check(): Promise<void> {
		const { store, sources } = this.#o;
		const config = store.config;
		if (!config.enabled || store.problem || !sources.ready()) return;
		let services: ServiceLike[] | null = null;
		if (config.events.services) {
			try {
				services = await sources.services();
			} catch {
				services = null;
			}
		}
		const now = this.#now();
		this.#lastCheck = now;
		// A stop Remora did is only forgotten once the service no longer looks stopped (or is not needed any more).
		const stopped = new Set((services ?? []).filter((s) => !s.running && s.tone === 'bad').map((s) => s.name));
		for (const name of [...this.#expected]) if (!stopped.has(name) && services) this.#expected.delete(name);
		const current = conditionsOf(config, { pools: sources.pools(), alerts: sources.alerts(), services }, this.#expected);
		const byKey = new Map(current.map((c) => [c.key, c]));
		const active = store.active;

		if (!store.baselined) {
			await store.recordActive(Object.fromEntries(current.map((c) => [c.key, { level: c.level, title: c.title, since: now }])));
			this.#seen.clear();
			this.#gone.clear();
			return;
		}

		// what is on, for kinds that are on (a kind that was switched off keeps nothing)
		const enabledKey = (key: string): boolean => {
			const prefix = key.split(':')[0];
			return prefix === 'space' ? config.events.space : prefix === 'alert' ? config.events.alerts : prefix === 'service' ? config.events.services : prefix === 'health' ? config.events.health : false;
		};
		const keep: Record<string, ActiveCondition> = {};
		for (const [key, v] of Object.entries(active)) if (enabledKey(key)) keep[key] = v;
		// services could not be read: leave their conditions as they are
		const unknown = (key: string) => key.startsWith('service:') && services === null;

		const news: Condition[] = [];
		const worse: Condition[] = [];
		for (const c of current) {
			const was = keep[c.key];
			if (was && !(was.level === 'warn' && c.level === 'bad')) {
				this.#seen.delete(c.key);
				this.#gone.delete(c.key);
				continue;
			}
			const p = this.#seen.get(c.key);
			const count = (p && p.level === c.level ? p.count : 0) + 1;
			this.#seen.set(c.key, { count, level: c.level });
			if (count >= REQUIRED_CHECKS) (was ? worse : news).push(c);
		}
		for (const key of [...this.#seen.keys()]) if (!byKey.has(key)) this.#seen.delete(key);

		const cleared: Array<{ key: string; was: ActiveCondition }> = [];
		for (const [key, was] of Object.entries(keep)) {
			if (byKey.has(key) || unknown(key)) {
				this.#gone.delete(key);
				continue;
			}
			const count = (this.#gone.get(key)?.count ?? 0) + 1;
			this.#gone.set(key, { count, level: was.level });
			if (count >= REQUIRED_CHECKS) cleared.push({ key, was });
		}
		for (const key of [...this.#gone.keys()]) if (!(key in keep)) this.#gone.delete(key);

		const report = [...news, ...worse];
		const tell = config.tellWhenCleared ? cleared : [];
		const next: Record<string, ActiveCondition> = { ...keep };
		for (const c of report) next[c.key] = { level: c.level, title: c.title, since: next[c.key]?.since ?? now };
		for (const c of cleared) delete next[c.key];
		const changed = report.length > 0 || cleared.length > 0 || Object.keys(keep).length !== Object.keys(active).length;

		if (report.length === 0 && tell.length === 0) {
			if (changed) await store.recordActive(next);
			return;
		}
		if (now < this.#retryAt) return;
		const message = compose(sources.host(), news, worse, tell.map((c) => c.was.title));
		try {
			await this.#o.send(config, store.secret, message);
			this.#note({ at: now, outcome: 'sent', subject: message.subject, error: null });
			await store.recordActive(next);
			for (const c of report) this.#seen.delete(c.key);
			for (const c of cleared) this.#gone.delete(c.key);
		} catch (err) {
			this.#retryAt = now + RETRY_MS;
			this.#note({ at: now, outcome: 'failed', subject: message.subject, error: (err as Error).message });
			this.#o.log?.(`notifications: could not send "${message.subject}": ${(err as Error).message}`);
		}
	}
}

/** One message for everything that changed in a check. */
export function compose(host: string, news: readonly Condition[], worse: readonly Condition[], cleared: readonly string[]): Message {
	const total = news.length + worse.length;
	let subject: string;
	if (total === 1 && cleared.length === 0) subject = `[Remora] ${host}: ${(news[0] ?? worse[0])!.title}`;
	else if (total === 0 && cleared.length === 1) subject = `[Remora] ${host}: resolved: ${cleared[0]}`;
	else subject = `[Remora] ${host}: ${[total ? `${total} problem${total === 1 ? '' : 's'}` : '', cleared.length ? `${cleared.length} resolved` : ''].filter(Boolean).join(', ')}`;
	const lines: string[] = [];
	const section = (head: string, list: readonly Condition[]) => {
		if (!list.length) return;
		lines.push(head, '');
		for (const c of list) lines.push(`- [${c.level === 'bad' ? 'RED' : 'AMBER'}] ${c.title}`, `  ${c.text}`, '');
	};
	section('New:', news);
	section('Got worse:', worse);
	if (cleared.length) {
		lines.push('Resolved:', '');
		for (const t of cleared) lines.push(`- ${t}`);
		lines.push('');
	}
	lines.push(`Sent by Remora, the companion UI for ${host}. Settings: the Notifications page.`);
	return { subject, text: lines.join('\n') + '\n' };
}
