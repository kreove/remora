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
import { alertMessage, formatBytes } from '../format.ts';
import { certificateNote, interfaceNote, type CertificateRow, type NetInterface } from '../network.ts';
import { secretNotice } from '../secret.ts';
import { describeDays } from '../space.ts';
import type { BackupProblem } from '../backups.ts';
import { describeQuota, errorText, quotaLevel, quotaPercent, tempLevel, tempLimits, type DiskFact, type QuotaRow } from '../watch.ts';
import { taskState } from '../snapshots.ts';
import { lastSlot, levelAtLeast, levelTone, type Condition, type NotifyConfig, type NotifyLogEntry, type NotifyStatus } from '../notify.ts';
import type { ActiveCondition, NotifyState } from './notify-store.ts';
import type { Message, Send } from './notify-mail.ts';
import { composeSummary, type SummaryData } from './summary.ts';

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

export interface ForecastLike {
	pool: string;
	/** Days until the usable space is gone at the current growth; null when there is no forecast (flat, shrinking, too little history). */
	daysLeft: number | null;
	perDay: number | null;
	left: number | null;
}
export interface AppLike {
	name?: unknown;
	upgrade_available?: unknown;
	latest_version?: unknown;
	human_version?: unknown;
	version?: unknown;
}
export interface TaskLike {
	id?: unknown;
	dataset?: unknown;
	enabled?: unknown;
	state?: unknown;
}
/** Conditions already reported, with the level they were reported at: they have to improve a little more before they count as gone. */
export type Held = ReadonlyMap<string, 'warn' | 'bad'>;

export interface NetworkLike {
	interfaces: Array<Pick<NetInterface, 'name' | 'description' | 'up' | 'addresses' | 'dhcp'>>;
	certificates: CertificateRow[];
}

export interface Sources {
	/** False while TrueNAS can't be reached: nothing is concluded from an empty list then. */
	ready(): boolean;
	host(): string;
	pools(): PoolLike[];
	alerts(): AlertLike[];
	services(): Promise<ServiceLike[]>;
	forecasts(): ForecastLike[];
	apps(): AppLike[];
	snapshotTasks(): TaskLike[];
	/** Disks with temperature and error counts; null when they could not be read. */
	disks(): Promise<DiskFact[] | null>;
	/** The boot pool's state; null when it could not be read. Optional: a source without it reports nothing about the boot pool. */
	bootPool?(): Promise<PoolLike | null>;
	/** Quotas and how full they are; null when they could not be read. */
	quotas(): Promise<QuotaRow[] | null>;
	/** What is wrong with replication, cloud sync and rsync tasks; null when they could not be read (never taken for "nothing wrong"). */
	backups(): Promise<BackupProblem[] | null>;
	/** Interfaces and certificates; null when they could not be read. */
	network(): Promise<NetworkLike | null>;
	/** When the Entra client secret ends (epoch ms), if known. */
	secretExpiresAt(): number | null;
	/** Everything the weekly summary says, read now. */
	summary(now: number): Promise<SummaryData>;
}

/** The first part of a condition's key, and the kind of event it belongs to. */
const KEY_KIND: Record<string, keyof NotifyConfig['events']> = { space: 'space', forecast: 'forecast', alert: 'alerts', service: 'services', health: 'health', net: 'network', cert: 'certificates', app: 'apps', task: 'tasks', disk: 'disks', quota: 'quotas', backup: 'backups' };

const PROBLEM_STATUS = new Set(['FAULTED', 'UNAVAIL', 'OFFLINE', 'REMOVED']);

/** The conditions that exist now, for the kinds switched on. `services` is null when they could not be read this time. */
export interface ConditionInput {
	pools: PoolLike[];
	alerts: AlertLike[];
	services: ServiceLike[] | null;
	forecasts?: ForecastLike[];
	apps?: AppLike[];
	snapshotTasks?: TaskLike[];
	network?: NetworkLike | null;
	disks?: DiskFact[] | null;
	/** The boot pool's name, state and health (not part of `pools`); null when it could not be read. */
	bootPool?: PoolLike | null;
	quotas?: QuotaRow[] | null;
	backups?: BackupProblem[] | null;
	secretExpiresAt?: number | null;
	now?: number;
}

export const FORECAST_WARN_DAYS = 60;
export const FORECAST_URGENT_DAYS = 14;

export function conditionsOf(config: NotifyConfig, input: ConditionInput, expectedStops: ReadonlySet<string> = new Set(), held: Held = new Map()): Condition[] {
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
	if (config.events.health && input.bootPool) {
		const name = typeof input.bootPool.name === 'string' ? input.bootPool.name : 'boot-pool';
		const status = typeof input.bootPool.status === 'string' ? input.bootPool.status : '';
		if (status && status !== 'ONLINE') {
			out.push({ key: 'health:boot-pool', kind: 'health', level: PROBLEM_STATUS.has(status) ? 'bad' : 'warn', title: `Boot pool ${name} is ${status.toLowerCase()}`, text: `TrueNAS reports the boot pool ${name} as ${status}. Check the Boot environments page and TrueNAS for which disk is affected: the server may not start again if its boot disk fails.` });
		} else if (input.bootPool.healthy === false) {
			out.push({ key: 'health:boot-pool', kind: 'health', level: 'warn', title: `Boot pool ${name} is not healthy`, text: `TrueNAS reports the boot pool ${name} as not healthy although it is online. Check the Boot environments page.` });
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
	if (config.events.forecast) {
		for (const f of input.forecasts ?? []) {
			if (f.daysLeft === null || f.daysLeft > FORECAST_WARN_DAYS) continue;
			const when = f.daysLeft < 1 ? 'within a day' : `in ${describeDays(f.daysLeft)}`;
			const rate = f.perDay !== null && f.perDay > 0 ? ` It is growing by about ${formatBytes(f.perDay)} a day${f.left !== null ? ` and ${formatBytes(f.left)} is left for data` : ''}.` : '';
			out.push({ key: `forecast:${f.pool}`, kind: 'forecast', level: f.daysLeft <= FORECAST_URGENT_DAYS ? 'bad' : 'warn', title: `Pool ${f.pool} is forecast to be full ${when}`, text: `At its growth over the last weeks, pool ${f.pool} runs out of space ${when}.${rate} The Space page shows which datasets grow.` });
		}
	}
	if (config.events.apps) {
		for (const a of input.apps ?? []) {
			const name = typeof a.name === 'string' ? a.name : null;
			if (!name || a.upgrade_available !== true) continue;
			const to = typeof a.latest_version === 'string' && a.latest_version ? ` (${a.latest_version})` : '';
			out.push({ key: `app:${name}`, kind: 'apps', level: 'warn', title: `App ${name} has an update${to}`, text: `A newer version of ${name} is available${to}. The Apps page shows what changes and can install it.` });
		}
	}
	if (config.events.tasks) {
		for (const t of input.snapshotTasks ?? []) {
			const st = taskState(t.state);
			if (st.state !== 'ERROR' || t.id === undefined || t.id === null) continue;
			out.push({ key: `task:${String(t.id)}`, kind: 'tasks', level: 'bad', title: `Snapshot task for ${String(t.dataset)} failed`, text: `The periodic snapshot task for ${String(t.dataset)} failed its last run${st.error ? `: ${st.error}` : ''}. The Snapshots page lists it.` });
		}
	}
	if (config.events.network && input.network) {
		for (const i of input.network.interfaces) {
			const n = interfaceNote(i);
			if (n) out.push({ key: `net:${i.name}`, kind: 'network', level: 'bad', title: `Network port ${i.name} is down`, text: n.text });
		}
	}
	if (config.events.certificates) {
		for (const c of input.network?.certificates ?? []) {
			const n = certificateNote(c);
			if (n) out.push({ key: `cert:${c.id}`, kind: 'certificates', level: n.tone === 'bad' ? 'bad' : 'warn', title: n.text.replace(/\.$/, ''), text: `${n.text} Renew or replace it in TrueNAS${c.name === 'truenas_default' ? '; Remora pins the certificate, so its TRUENAS_TLS_FINGERPRINT has to be updated afterwards' : ''}.` });
		}
		const secret = secretNotice(input.secretExpiresAt, input.now ?? Date.now());
		if (secret) {
			const days = Math.ceil(((input.secretExpiresAt as number) - (input.now ?? Date.now())) / 86_400_000);
			out.push({ key: 'cert:entra', kind: 'certificates', level: days <= 14 ? 'bad' : 'warn', title: secret.text.replace(/\.$/, '').replace(/\. If sign-in.*$/, ''), text: `${secret.text} ${secret.advice}` });
		}
	}
	if (config.events.disks) {
		for (const d of input.disks ?? []) {
			const label = d.model ? `${d.name} (${d.model})` : d.name;
			const tkey = `disk:${d.name}:temp`;
			const level = tempLevel(d.type, d.temperature, held.get(tkey) ?? null);
			if (level) {
				const limits = tempLimits(d.type);
				out.push({ key: tkey, kind: 'disks', level, title: `Disk ${d.name} is at ${d.temperature} °C`, text: `Disk ${label} in pool ${d.pool} is at ${d.temperature} °C (${level === 'bad' ? 'red' : 'amber'} from ${level === 'bad' ? limits.bad : limits.warn} °C). Check the fans and airflow; the Monitoring page shows its temperature over time.` });
			}
			if (d.readErrors + d.writeErrors + d.checksumErrors > 0) {
				out.push({ key: `disk:${d.pool}/${d.name}:errors`, kind: 'disks', level: 'warn', title: `Disk ${d.name} has errors`, text: `ZFS has counted ${errorText(d)} against disk ${label} in pool ${d.pool}. A few can be a cable or a one-off; a count that keeps growing is a failing disk. The ZFS page shows each disk's counters.` });
			}
		}
	}
	if (config.events.quotas) {
		for (const q of input.quotas ?? []) {
			const key = `quota:${q.dataset}:${q.kind}`;
			const level = quotaLevel(q, held.get(key) ?? null);
			if (!level) continue;
			out.push({ key, kind: 'quotas', level, title: `${q.dataset} is at ${Math.floor(quotaPercent(q))}% of its quota`, text: `${describeQuota(q)} Writes to it fail once the quota is reached. Raise the quota in the dataset editor, or free space in it.` });
		}
	}
	if (config.events.backups) {
		for (const b of input.backups ?? []) out.push({ key: `backup:${b.key}`, kind: 'backups', level: b.level, title: b.title, text: b.text });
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
	store: NotifyState;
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
	#weeklyRetryAt = 0;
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

	/** Sends the weekly summary now (the "send it now" button), whatever the schedule says. Throws with a readable reason. */
	async sendSummary(config: NotifyConfig = this.#o.store.config, password: string | null = this.#o.store.secret): Promise<void> {
		const now = this.#now();
		const message = composeSummary(await this.#o.sources.summary(now), now);
		try {
			await this.#o.send(config, password, message);
			this.#note({ at: now, outcome: 'sent', subject: message.subject, error: null });
		} catch (err) {
			this.#note({ at: now, outcome: 'failed', subject: message.subject, error: (err as Error).message });
			throw err;
		}
	}

	/** Sends the weekly summary when its slot has come and it has not been sent. */
	async #weekly(now: number): Promise<void> {
		const { store } = this.#o;
		const w = store.config.weekly;
		if (!w.enabled) return;
		const slot = lastSlot(now, w);
		const last = store.lastWeekly;
		if (last === null) {
			// nothing says when it last ran (the file was edited by hand): count from the slot that has just passed
			await store.markWeekly(slot);
			return;
		}
		if (slot <= last || now < this.#weeklyRetryAt) return;
		try {
			await this.sendSummary();
			await store.markWeekly(slot);
		} catch (err) {
			this.#weeklyRetryAt = now + RETRY_MS;
			this.#o.log?.(`notifications: the weekly summary could not be sent: ${(err as Error).message}`);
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
		await this.#weekly(this.#now());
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
		const needNetwork = config.events.network || config.events.certificates;
		let network: NetworkLike | null = null;
		if (needNetwork) {
			try {
				network = await sources.network();
			} catch {
				network = null;
			}
		}
		let disks: DiskFact[] | null = null;
		if (config.events.disks) disks = await sources.disks().catch(() => null);
		let bootPool: PoolLike | null = null;
		if (config.events.health && sources.bootPool) bootPool = await sources.bootPool().catch(() => null);
		let quotas: QuotaRow[] | null = null;
		if (config.events.quotas) quotas = await sources.quotas().catch(() => null);
		let backups: BackupProblem[] | null = null;
		if (config.events.backups) backups = await sources.backups().catch(() => null);
		const current = conditionsOf(
			config,
			{ pools: sources.pools(), alerts: sources.alerts(), services, forecasts: sources.forecasts(), apps: sources.apps(), snapshotTasks: sources.snapshotTasks(), network, disks, bootPool, quotas, backups, secretExpiresAt: sources.secretExpiresAt(), now },
			this.#expected,
			new Map(Object.entries(store.active).map(([k, v]) => [k, v.level] as const))
		);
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
			const kind = KEY_KIND[prefix ?? ''];
			return kind ? config.events[kind] : false;
		};
		const keep: Record<string, ActiveCondition> = {};
		for (const [key, v] of Object.entries(active)) if (enabledKey(key)) keep[key] = v;
		// services could not be read: leave their conditions as they are
		const unknown = (key: string) => (key.startsWith('service:') && services === null) || (key === 'health:boot-pool' && !!sources.bootPool && bootPool === null) || (key.startsWith('disk:') && disks === null) || (key.startsWith('quota:') && quotas === null) || (key.startsWith('backup:') && backups === null) || ((key.startsWith('net:') || (key.startsWith('cert:') && key !== 'cert:entra')) && network === null);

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
