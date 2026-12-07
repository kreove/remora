/**
 * Email notifications: what Remora tells admins about, and the settings that say where to send it. Pure types, validation and the
 * rules for which conditions exist, shared by the server (`server/notifier.ts` watches, `server/notify-mail.ts` sends) and the
 * Notifications page.
 *
 * Nothing here is a secret: the SMTP password is kept by the server and never comes back out (`NotifyView.passwordSet` only says
 * whether there is one).
 */

export const EVENT_KINDS = ['space', 'alerts', 'services', 'health'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const EVENT_LABELS: Record<EventKind, { label: string; hint: string }> = {
	space: { label: 'Pool space', hint: 'A pool passes 80% (amber) or 90% (red) full.' },
	alerts: { label: 'TrueNAS alerts', hint: 'A new alert at or above the level below.' },
	services: { label: 'Service stopped', hint: 'A service that enabled shares need is not running (SMB, NFS). A stop you do from Remora is not reported.' },
	health: { label: 'Pool health', hint: 'A pool is degraded, faulted or offline.' }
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
}

export const DEFAULT_CONFIG: NotifyConfig = {
	enabled: false,
	host: '',
	port: 587,
	security: 'starttls',
	username: '',
	from: '',
	to: [],
	events: { space: true, alerts: true, services: true, health: true },
	minAlertLevel: 'WARNING',
	tellWhenCleared: true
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

/** The settings from a form or a file, checked. Returns the problems found (empty when fine). */
export function parseConfig(raw: unknown): { config: NotifyConfig; problems: string[] } {
	const problems: string[] = [];
	const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const text = (k: string): string => (typeof body[k] === 'string' ? (body[k] as string).trim() : '');
	const events = { ...DEFAULT_CONFIG.events };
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
		tellWhenCleared: typeof body.tellWhenCleared === 'boolean' ? body.tellWhenCleared : DEFAULT_CONFIG.tellWhenCleared
	};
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
