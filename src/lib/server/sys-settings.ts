/**
 * Turns TrueNAS's system general settings, NTP servers and choice lists into what the System settings page shows (`lib/sys-settings.ts`). Read defensively:
 * a missing field is a missing value. Nothing secret is among the fields.
 */
import type { Choice, GeneralSettings, NtpServer, SysSettingsResponse } from '../sys-settings.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const whole = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);
const strings = (v: unknown): string[] => arr(v).filter((x): x is string => typeof x === 'string');

export function toGeneral(raw: unknown): GeneralSettings | null {
	const r = obj(raw);
	const timezone = text(r.timezone);
	const httpsPort = whole(r.ui_httpsport);
	const httpPort = whole(r.ui_port);
	if (!timezone || httpsPort === null || httpPort === null) return null;
	return {
		timezone,
		kbdmap: text(r.kbdmap) ?? '',
		usageCollection: typeof r.usage_collection === 'boolean' ? r.usage_collection : null,
		dsAuth: r.ds_auth === true,
		certificateName: text(r.ui_certificate_name),
		httpPort,
		httpsPort,
		httpsRedirect: r.ui_httpsredirect === true,
		protocols: strings(r.ui_httpsprotocols),
		addresses: strings(r.ui_address),
		v6addresses: strings(r.ui_v6address),
		allowlist: strings(r.ui_allowlist)
	};
}

export function toNtpServers(rows: unknown): NtpServer[] {
	const out: NtpServer[] = [];
	for (const raw of arr(rows)) {
		const r = obj(raw);
		const id = whole(r.id);
		const address = text(r.address);
		if (id === null || !address) continue;
		out.push({ id, address, burst: r.burst === true, iburst: r.iburst !== false, prefer: r.prefer === true, minpoll: whole(r.minpoll) ?? 6, maxpoll: whole(r.maxpoll) ?? 10, nts: r.nts === true });
	}
	return out.sort((a, b) => a.address.localeCompare(b.address));
}

/** `{id: label}` objects (time zones, keyboard layouts) as a sorted list. */
export function toChoices(raw: unknown): Choice[] | null {
	const r = obj(raw);
	const keys = Object.keys(r);
	if (!keys.length) return null;
	return keys.map((id) => ({ id, label: text(r[id]) ?? id })).sort((a, b) => a.label.localeCompare(b.label));
}

export function toAddressChoices(v4: unknown, v6: unknown): { v4: string[]; v6: string[] } | null {
	const a = Object.keys(obj(v4));
	const b = Object.keys(obj(v6));
	return a.length || b.length ? { v4: a.sort(), v6: b.sort() } : null;
}

export function toSysSettings(facts: { config: unknown; ntp: unknown; timezones: unknown; keymaps: unknown; v4: unknown; v6: unknown; problems: string[]; now: number }): SysSettingsResponse {
	return {
		general: toGeneral(facts.config),
		ntp: facts.ntp === null ? null : toNtpServers(facts.ntp),
		timezones: toChoices(facts.timezones),
		keymaps: toChoices(facts.keymaps),
		addressChoices: toAddressChoices(facts.v4, facts.v6),
		problems: facts.problems,
		readAt: facts.now
	};
}
