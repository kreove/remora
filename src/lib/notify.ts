/**
 * Email notifications: what Remora tells admins about, and the settings that say where to send it. Pure types, validation and the
 * rules for which conditions exist, shared by the server (`server/notifier.ts` watches, `server/notify-mail.ts` sends) and the
 * Notifications page.
 *
 * Nothing here is a secret: the SMTP password is kept by the server and never comes back out (`NotifyView.passwordSet` only says
 * whether there is one).
 */

export const EVENT_KINDS = ['space', 'forecast', 'alerts', 'services', 'health', 'network', 'certificates', 'apps', 'tasks', 'disks', 'quotas', 'backups'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const EVENT_LABELS: Record<EventKind, { label: string; hint: string }> = {
	space: { label: 'Pool space', hint: 'A pool passes 80% (amber) or 90% (red) full.' },
	forecast: { label: 'Pool forecast', hint: 'A pool is forecast to fill within 60 days (amber) or 14 days (red), from the growth Remora has recorded.' },
	alerts: { label: 'TrueNAS alerts', hint: 'A new alert at or above the level below.' },
	services: { label: 'Service stopped', hint: 'A service that enabled shares need is not running (SMB, NFS). A stop you do from Remora is not reported.' },
	health: { label: 'Pool health', hint: 'A pool is degraded, faulted or offline.' },
	network: { label: 'Network link', hint: 'A port that has an address is down.' },
	certificates: { label: 'Certificates', hint: 'A TrueNAS certificate ends within 30 days (red within 7), or the Entra client secret within 45 days (red within 14).' },
	apps: { label: 'App updates', hint: 'An app has a newer version to install.' },
	tasks: { label: 'Snapshot tasks', hint: 'A periodic snapshot task failed its last run.' },
	disks: { label: 'Disks', hint: 'A disk runs hot (hard disk from 50 °C, red from 55; SSD from 65, red from 70) or ZFS has counted read, write or checksum errors against it.' },
	backups: { label: 'Backup tasks', hint: 'A replication, cloud sync or rsync task failed its last run (red), or one that runs by itself has not succeeded in over a week (amber).' },
	quotas: { label: 'Dataset quotas', hint: 'A dataset has used up to its quota warning level (80% unless the dataset sets another), red at its critical level (95%).' }
};

export const ALERT_LEVELS = ['WARNING', 'ERROR', 'CRITICAL'] as const;
export type AlertLevel = (typeof ALERT_LEVELS)[number];

export const SECURITY = ['starttls', 'ssl', 'none'] as const;
export type Security = (typeof SECURITY)[number];

export const SECURITY_LABELS: Record<Security, string> = {
	starttls: 'STARTTLS (usually port 587)',
	ssl: 'SSL/TLS from the start (usually port 465)',
	none: 'None (plain text, only for a relay on a trusted network, usually port 25)'
};

export interface WeeklyConfig {
	enabled: boolean;
	/** 0 = Sunday … 6 = Saturday, as in the time zone below. */
	day: number;
	/** 0-23, in the time zone below. */
	hour: number;
	/** An IANA name such as Europe/Copenhagen. */
	timezone: string;
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export interface NotifyConfig {
	enabled: boolean;
	host: string;
	port: number;
	security: Security;
	/** Empty: the server needs no sign-in. */
	username: string;
	from: string;
	to: string[];
	events: Record<EventKind, boolean>;
	minAlertLevel: AlertLevel;
	/** Also send a message when a condition has gone away. */
	tellWhenCleared: boolean;
	/** A summary of how things stand, sent once a week. */
	weekly: WeeklyConfig;
}

export const DEFAULT_CONFIG: NotifyConfig = {
	enabled: false,
	host: '',
	port: 587,
	security: 'starttls',
	username: '',
	from: '',
	to: [],
	events: { space: true, forecast: true, alerts: true, services: true, health: true, network: true, certificates: true, apps: true, tasks: true, disks: true, quotas: true, backups: true },
	minAlertLevel: 'WARNING',
	tellWhenCleared: true,
	weekly: { enabled: false, day: 1, hour: 8, timezone: 'Europe/Copenhagen' }
};

/** What the page shows: the settings, and whether a password is stored (never the password). */
export interface NotifyView {
	configured: boolean;
	/** Why settings can't be kept (no file, or it can't be written/read). */
	problem: string | null;
	config: NotifyConfig;
	passwordSet: boolean;
	status: NotifyStatus;
}

export interface NotifyLogEntry {
	at: number;
	/** "sent" or "failed", with what the message was about. */
	outcome: 'sent' | 'failed';
	subject: string;
	error: string | null;
}

export interface NotifyStatus {
	/** How many conditions are being watched right now (and so would have been reported when they appeared). */
	active: number;
	lastCheck: number | null;
	log: NotifyLogEntry[];
}

/** A thing worth telling someone about. Its `key` is what makes it "the same one" from check to check. */
export interface Condition {
	key: string;
	kind: EventKind;
	level: 'warn' | 'bad';
	title: string;
	text: string;
}

const ADDRESS = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$|^\[[0-9A-Fa-f:.]+\]$/;

export function isAddress(v: string): boolean {
	return v.length <= 254 && ADDRESS.test(v);
}

/** "a@x.dk, b@y.dk" or a list → the addresses. */
export function splitAddresses(v: unknown): string[] {
	const parts = Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/[\s,;]+/) : [];
	return [...new Set(parts.map((p) => p.trim()).filter(Boolean))];
}

/**
 * The settings from a form or a file, checked. Returns the problems found (empty when fine). `missingEvents` is what an event kind
 * that is not mentioned counts as: a form always sends every kind, but a file written before a kind existed does not, and a kind
 * nobody has switched on must not start reporting by itself.
 */
export function parseConfig(raw: unknown, missingEvents = true): { config: NotifyConfig; problems: string[] } {
	const problems: string[] = [];
	const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const text = (k: string): string => (typeof body[k] === 'string' ? (body[k] as string).trim() : '');
	const events = { ...DEFAULT_CONFIG.events };
	for (const k of EVENT_KINDS) events[k] = missingEvents;
	const rawEvents = body.events && typeof body.events === 'object' ? (body.events as Record<string, unknown>) : {};
	for (const k of EVENT_KINDS) if (typeof rawEvents[k] === 'boolean') events[k] = rawEvents[k];
	const security = (SECURITY as readonly string[]).includes(String(body.security)) ? (body.security as Security) : DEFAULT_CONFIG.security;
	const minAlertLevel = (ALERT_LEVELS as readonly string[]).includes(String(body.minAlertLevel)) ? (body.minAlertLevel as AlertLevel) : DEFAULT_CONFIG.minAlertLevel;
	const port = typeof body.port === 'number' ? body.port : Number(text('port') || DEFAULT_CONFIG.port);
	const config: NotifyConfig = {
		enabled: body.enabled === true,
		host: text('host'),
		port,
		security,
		username: text('username'),
		from: text('from'),
		to: splitAddresses(body.to),
		events,
		minAlertLevel,
		tellWhenCleared: typeof body.tellWhenCleared === 'boolean' ? body.tellWhenCleared : DEFAULT_CONFIG.tellWhenCleared,
		weekly: weeklyOf(body.weekly)
	};
	if (config.weekly.enabled && !validTimezone(config.weekly.timezone)) problems.push('The time zone for the weekly summary is not one Remora knows (use a name such as Europe/Copenhagen).');
	if (config.weekly.enabled && !(Number.isInteger(config.weekly.hour) && config.weekly.hour >= 0 && config.weekly.hour <= 23)) problems.push('The hour of the weekly summary is from 0 to 23.');
	if (config.weekly.enabled && !(Number.isInteger(config.weekly.day) && config.weekly.day >= 0 && config.weekly.day <= 6)) problems.push('Pick a day for the weekly summary.');
	if (config.host && (!HOST.test(config.host) || config.host.length > 253)) problems.push('The mail server is a host name or an IP address.');
	if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) problems.push('The port is a number from 1 to 65535.');
	if (config.username.length > 254) problems.push('The user name is too long.');
	if (config.from && !isAddress(config.from)) problems.push('"From" is not an email address.');
	for (const a of config.to) if (!isAddress(a)) problems.push(`"${a}" is not an email address.`);
	if (config.to.length > 10) problems.push('At most 10 recipients.');
	if (config.enabled) {
		if (!config.host) problems.push('Say which mail server to use.');
		if (!config.from) problems.push('Say which address the messages come from.');
		if (!config.to.length) problems.push('Say who should get the messages.');
		if (!EVENT_KINDS.some((k) => config.events[k])) problems.push('Pick at least one thing to tell about.');
	}
	return { config, problems };
}

function weeklyOf(raw: unknown): WeeklyConfig {
	const w = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const d = DEFAULT_CONFIG.weekly;
	return {
		enabled: w.enabled === true,
		day: typeof w.day === 'number' ? w.day : d.day,
		hour: typeof w.hour === 'number' ? w.hour : d.hour,
		timezone: typeof w.timezone === 'string' && w.timezone.trim() ? w.timezone.trim() : d.timezone
	};
}

export function validTimezone(name: string): boolean {
	try {
		new Intl.DateTimeFormat('en-GB', { timeZone: name });
		return true;
	} catch {
		return false;
	}
}

/**
 * The most recent moment, at or before `now`, that is `hour`:00 on `day` in the time zone (epoch ms). Searched in quarter hours so
 * zones with odd offsets work; at most eight days back.
 */
export function lastSlot(now: number, weekly: Pick<WeeklyConfig, 'day' | 'hour' | 'timezone'>): number {
	const QUARTER = 900_000;
	const fmt = new Intl.DateTimeFormat('en-US', { timeZone: weekly.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
	const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
	for (let t = Math.floor(now / QUARTER) * QUARTER, i = 0; i < 8 * 96; t -= QUARTER, i++) {
		const parts = Object.fromEntries(fmt.formatToParts(new Date(t)).map((p) => [p.type, p.value]));
		if (names.indexOf(parts.weekday ?? '') === weekly.day && Number(parts.hour) === weekly.hour && Number(parts.minute) === 0) return t;
	}
	return now;
}

const LEVEL_RANK: Record<string, number> = { INFO: 0, NOTICE: 1, WARNING: 2, ERROR: 3, CRITICAL: 4, ALERT: 5, EMERGENCY: 6 };

/** True when an alert's level is at or above `min`. An unknown level counts as serious (better a message too many). */
export function levelAtLeast(level: unknown, min: AlertLevel): boolean {
	const rank = LEVEL_RANK[String(level).toUpperCase()];
	return rank === undefined ? true : rank >= LEVEL_RANK[min]!;
}

/** Alert levels above WARNING are red, WARNING is amber. */
export function levelTone(level: unknown): 'warn' | 'bad' {
	const rank = LEVEL_RANK[String(level).toUpperCase()];
	return rank !== undefined && rank <= LEVEL_RANK.WARNING! ? 'warn' : 'bad';
}
