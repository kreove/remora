/**
 * The System settings page: time zone and keyboard, NTP servers, access to the web interface (ports, listen addresses, HTTPS redirect, TLS versions,
 * allow list) and two switches (usage data, directory logins). Types and the rules the forms and the server share (pure).
 */
import { isIPv4, isIPv6 } from './net-edit.ts';

export interface WebAccess {
	httpPort: number;
	httpsPort: number;
	httpsRedirect: boolean;
	protocols: string[];
	addresses: string[];
	v6addresses: string[];
	allowlist: string[];
}

export interface GeneralSettings extends WebAccess {
	timezone: string;
	kbdmap: string;
	/** Null: the person was never asked. */
	usageCollection: boolean | null;
	dsAuth: boolean;
	certificateName: string | null;
}

export interface NtpServer {
	id: number;
	address: string;
	burst: boolean;
	iburst: boolean;
	prefer: boolean;
	minpoll: number;
	maxpoll: number;
	nts: boolean;
}

export interface Choice {
	id: string;
	label: string;
}

export interface SysSettingsResponse {
	general: GeneralSettings | null;
	ntp: NtpServer[] | null;
	timezones: Choice[] | null;
	keymaps: Choice[] | null;
	/** Addresses the web interface can listen on. */
	addressChoices: { v4: string[]; v6: string[] } | null;
	problems: string[];
	readAt: number;
}

/** What `GET /api/system/settings` says about how Remora reaches this server (admins). */
export interface SysSettingsInfo {
	/** The address Remora uses (host, with a port when it is not 443). */
	host: string;
	/** Remora can save a new address for this server (it is on the Servers page), so it can follow a new HTTPS port. */
	canSetHost: boolean;
}

export const TLS_VERSIONS = ['TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'] as const;
export const OLD_TLS = ['TLSv1', 'TLSv1.1'];

// ---- locale -----------------------------------------------------------------------------------------------------------------

export function localeProblem(kind: 'time zone' | 'keyboard layout', value: string, choices: readonly Choice[] | null): string | null {
	if (!value) return `Pick a ${kind}.`;
	if (!choices) return `The ${kind}s could not be read.`;
	return choices.some((c) => c.id === value) ? null : `${value} is not a ${kind} this server offers.`;
}

// ---- NTP --------------------------------------------------------------------------------------------------------------------

export const POLL_MIN = 4;
export const POLL_MAX = 17;
export const MAX_NTP = 10;

export interface NtpDraft {
	address: string;
	burst: boolean;
	iburst: boolean;
	prefer: boolean;
	minpoll: number;
	maxpoll: number;
	nts: boolean;
}

export const NTP_DEFAULTS: NtpDraft = { address: '', burst: false, iburst: true, prefer: false, minpoll: 6, maxpoll: 10, nts: false };

export function ntpAddressProblem(address: string): string | null {
	const a = address.trim();
	if (!a) return 'Type the address of the time server.';
	if (a.length > 253) return 'The address is at most 253 characters.';
	if (/\s/.test(a) || /[/\\@?#]/.test(a)) return 'The address is a name or IP address, like pool.ntp.org or 10.0.0.1, with no http:// or spaces.';
	if (isIPv4(a) || isIPv6(a)) return null;
	if (/^[0-9.]+$/.test(a)) return `${a} is not a valid IP address.`;
	if (!/^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/.test(a)) return `${a} is not a valid host name.`;
	return null;
}

export function ntpProblems(d: NtpDraft): string[] {
	const out: string[] = [];
	const a = ntpAddressProblem(d.address);
	if (a) out.push(a);
	for (const [name, v] of [['Minimum', d.minpoll], ['Maximum', d.maxpoll]] as const) {
		if (!Number.isInteger(v) || v < POLL_MIN || v > POLL_MAX) out.push(`${name} poll is a whole number from ${POLL_MIN} to ${POLL_MAX} (a power of two of seconds: ${POLL_MIN} is 16 s, ${POLL_MAX} is about 36 hours).`);
	}
	if (Number.isInteger(d.minpoll) && Number.isInteger(d.maxpoll) && d.minpoll >= d.maxpoll) out.push('The minimum poll must be lower than the maximum.');
	return out;
}

export const ntpDraftOf = (s: NtpServer): NtpDraft => ({ address: s.address, burst: s.burst, iburst: s.iburst, prefer: s.prefer, minpoll: s.minpoll, maxpoll: s.maxpoll, nts: s.nts });

export type NtpField = 'address' | 'burst' | 'iburst' | 'prefer' | 'minpoll' | 'maxpoll' | 'nts';
const NTP_FIELDS: readonly NtpField[] = ['address', 'burst', 'iburst', 'prefer', 'minpoll', 'maxpoll', 'nts'];

export function ntpChanged(current: NtpDraft, next: NtpDraft): NtpField[] {
	return NTP_FIELDS.filter((f) => (f === 'address' ? current.address.trim().toLowerCase() !== next.address.trim().toLowerCase() : current[f] !== next[f]));
}

// ---- web interface access ---------------------------------------------------------------------------------------------------

/** Ports another service on the box is known to use: a web interface there would collide with it. */
export const RESERVED_PORTS: Readonly<Record<number, string>> = { 22: 'SSH', 25: 'mail', 53: 'DNS', 111: 'NFS (portmapper)', 139: 'SMB', 445: 'SMB', 2049: 'NFS', 3260: 'iSCSI', 4420: 'NVMe-oF' };

export function portProblem(label: string, port: number): string | null {
	if (!Number.isInteger(port) || port < 1 || port > 65535) return `${label} is a whole number from 1 to 65535.`;
	const used = RESERVED_PORTS[port];
	return used ? `${label} ${port} is used by ${used}.` : null;
}

export const MAX_ALLOW = 100;

/** An allow-list entry: an IP address or a network (`10.0.0.0/8`, `fd00::/8`). */
export function allowEntryProblem(entry: string): string | null {
	const e = entry.trim();
	if (!e) return 'An allow list entry is empty.';
	const m = /^([^/\s]+)(?:\/(\d{1,3}))?$/.exec(e);
	if (!m) return `${e} is not an IP address or network.`;
	const v4 = isIPv4(m[1]!);
	const v6 = !v4 && isIPv6(m[1]!);
	if (!v4 && !v6) return `${e} is not an IP address or network.`;
	if (m[2] !== undefined && Number(m[2]) > (v4 ? 32 : 128)) return `${e}: the prefix is at most ${v4 ? 32 : 128}.`;
	return null;
}

export function listenProblem(family: 4 | 6, list: readonly string[], choices: readonly string[] | null): string | null {
	const name = family === 4 ? 'IPv4' : 'IPv6';
	if (list.length < 1) return `Listen on at least one ${name} address.`;
	if (new Set(list.map((a) => a.toLowerCase())).size !== list.length) return `A ${name} address is listed twice.`;
	for (const a of list) {
		if (!(family === 4 ? isIPv4(a) : isIPv6(a))) return `${a} is not an ${name} address.`;
		if (choices && !choices.includes(a)) return `${a} is not an address this server has.`;
	}
	return null;
}

export function protocolsProblem(list: readonly string[]): string | null {
	if (!list.length) return 'Pick at least one TLS version.';
	for (const p of list) if (!(TLS_VERSIONS as readonly string[]).includes(p)) return `${p} is not a TLS version.`;
	if (new Set(list).size !== list.length) return 'A TLS version is listed twice.';
	// Remora's own connection (Node) speaks TLS 1.2 and 1.3 only
	if (!list.includes('TLSv1.2') && !list.includes('TLSv1.3')) return 'Keep TLS 1.2 or 1.3: older versions alone are refused by modern clients, Remora included.';
	return null;
}

export type WebField = 'HTTPS port' | 'HTTP port' | 'listen addresses' | 'HTTPS redirect' | 'TLS versions' | 'allow list';

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join('\n').toLowerCase() === [...b].sort().join('\n').toLowerCase();

export function webChanged(cur: WebAccess, next: WebAccess): WebField[] {
	const out: WebField[] = [];
	if (cur.httpsPort !== next.httpsPort) out.push('HTTPS port');
	if (cur.httpPort !== next.httpPort) out.push('HTTP port');
	if (!sameSet(cur.addresses, next.addresses) || !sameSet(cur.v6addresses, next.v6addresses)) out.push('listen addresses');
	if (cur.httpsRedirect !== next.httpsRedirect) out.push('HTTPS redirect');
	if (!sameSet(cur.protocols, next.protocols)) out.push('TLS versions');
	if (!sameSet(cur.allowlist, next.allowlist)) out.push('allow list');
	return out;
}

/** Fields that can cut Remora (or the person's browser) off from the server. */
export const CUTTING_FIELDS: readonly WebField[] = ['HTTPS port', 'listen addresses', 'allow list', 'TLS versions'];

export function webProblems(w: WebAccess, v4Choices: readonly string[] | null, v6Choices: readonly string[] | null): string | null {
	return (
		portProblem('The HTTPS port', w.httpsPort) ??
		portProblem('The HTTP port', w.httpPort) ??
		(w.httpsPort === w.httpPort ? 'The HTTP and HTTPS ports must differ.' : null) ??
		listenProblem(4, w.addresses, v4Choices) ??
		listenProblem(6, w.v6addresses, v6Choices) ??
		protocolsProblem(w.protocols) ??
		(w.allowlist.length > MAX_ALLOW ? `At most ${MAX_ALLOW} allow list entries.` : null) ??
		w.allowlist.map(allowEntryProblem).find((p) => p !== null) ??
		(new Set(w.allowlist.map((a) => a.trim().toLowerCase())).size !== w.allowlist.length ? 'An allow list entry is listed twice.' : null) ??
		null
	);
}

/** Splits a saved host: "nas", "nas:8443", "10.0.0.5:8443", "[fd00::5]:8443" or a bare IPv6 address. */
export function splitHost(host: string): { name: string; port: number } {
	const v6 = /^\[([0-9a-f:.]+)\](?::(\d{1,5}))?$/i.exec(host);
	if (v6) return { name: v6[1]!, port: v6[2] ? Number(v6[2]) : 443 };
	if ((host.match(/:/g) ?? []).length === 1) {
		const [name, port] = host.split(':') as [string, string];
		if (/^\d{1,5}$/.test(port)) return { name, port: Number(port) };
	}
	return { name: host, port: 443 };
}

/** The host written with a port only when it is not 443 (a bare IPv6 address gets its brackets then). */
export function hostWithPort(host: string, port: number): string {
	const { name } = splitHost(host);
	if (port === 443) return name;
	return name.includes(':') ? `[${name}]:${port}` : `${name}:${port}`;
}

/** The port in a saved host, 443 when none. */
export const portOfHost = (host: string): number => splitHost(host).port;
