/**
 * Changing the system settings: `POST /api/system/settings {action, …}`. User's OK 2026-12-16 ("add the system settings page", with: time zone and keyboard, NTP servers,
 * web interface access, usage data and directory logins).
 *
 * Actions: `locale` (time zone, keyboard layout), `switches` (usage data, directory logins), `ntp-create|update|delete`, `web-access` (ports, listen addresses, HTTPS
 * redirect, TLS versions, allow list). One change per request, each checked against a freshly read state (`sysBlocked`); a part TrueNAS could not answer stops the change.
 * `system.general.update` is sent with only the fields that differ and never mixes a `ui_*` field with another kind; **never** `ui_consolemsg`, `ui_x_frame_options`, `ui_certificate`
 * (the certificate has its own flow), `system.ntpserver.*` with `force`. Time zone, keyboard and the two switches apply at once. **Web access can cut Remora and the person off**:
 * it is sent with `ui_restart_delay` and TrueNAS's `rollback_timeout`, and only confirmed (`system.general.checkin`) once Remora has seen the interface restart, reached the server
 * again (on the new HTTPS port when that changed: the server's saved address follows it, and goes back on any failure) and read the settings back right. Otherwise TrueNAS undoes
 * the change by itself.
 */
import type { GeneralUpdateParam, NtpParam } from '../api/extra.ts';
import {
	CUTTING_FIELDS,
	localeProblem,
	MAX_NTP,
	NTP_DEFAULTS,
	ntpChanged,
	ntpDraftOf,
	ntpProblems,
	webChanged,
	webProblems,
	hostWithPort,
	portOfHost,
	type NtpDraft,
	type SysSettingsResponse,
	type WebAccess
} from '../sys-settings.ts';
import { asObject } from './dataset-writes.ts';
import { InputError } from './shares.ts';
import { CallTimeoutError, ConnectionClosedError, TrueNASError } from './truenas/connection.ts';
import type { Actor, Writer } from './writer.ts';

export type SysInput =
	| { action: 'locale'; timezone?: string; kbdmap?: string }
	| { action: 'switches'; usageCollection?: boolean; dsAuth?: boolean; acceptDsAuthOff: boolean }
	| ({ action: 'ntp-create'; acceptNts: boolean } & NtpDraft)
	| { action: 'ntp-update'; id: number; changes: Partial<NtpDraft>; acceptNts: boolean }
	| { action: 'ntp-delete'; id: number; confirm: string; acceptLast: boolean }
	| ({ action: 'web-access'; acceptCut: boolean } & WebAccess);

const str = (v: unknown, what: string): string => {
	if (typeof v !== 'string') throw new InputError(`${what} must be text.`);
	return v.trim();
};
const bool = (v: unknown, what: string, dflt = false): boolean => {
	if (v === undefined) return dflt;
	if (typeof v !== 'boolean') throw new InputError(`${what} must be true or false.`);
	return v;
};
const whole = (v: unknown, what: string): number => {
	if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new InputError(`${what} must be a whole number.`);
	return v;
};
const list = (v: unknown, what: string): string[] => {
	if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new InputError(`${what} must be a list of text.`);
	return (v as string[]).map((x) => x.trim());
};

export function parseSysInput(raw: unknown): SysInput {
	const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
	if (!o) throw new InputError('Expected a JSON object.');
	switch (o.action) {
		case 'locale': {
			const b = asObject(o, ['action', 'timezone', 'kbdmap']);
			const out: SysInput = { action: 'locale' };
			if (b.timezone !== undefined) out.timezone = str(b.timezone, 'The time zone');
			if (b.kbdmap !== undefined) out.kbdmap = str(b.kbdmap, 'The keyboard layout');
			return out;
		}
		case 'switches': {
			const b = asObject(o, ['action', 'usageCollection', 'dsAuth', 'acceptDsAuthOff']);
			const out: SysInput = { action: 'switches', acceptDsAuthOff: bool(b.acceptDsAuthOff, 'acceptDsAuthOff') };
			if (b.usageCollection !== undefined) out.usageCollection = bool(b.usageCollection, 'Usage data');
			if (b.dsAuth !== undefined) out.dsAuth = bool(b.dsAuth, 'Directory logins');
			return out;
		}
		case 'ntp-create': {
			const b = asObject(o, ['action', 'address', 'burst', 'iburst', 'prefer', 'minpoll', 'maxpoll', 'nts', 'acceptNts']);
			return {
				action: 'ntp-create',
				address: str(b.address, 'The address'),
				burst: bool(b.burst, 'burst', NTP_DEFAULTS.burst),
				iburst: bool(b.iburst, 'iburst', NTP_DEFAULTS.iburst),
				prefer: bool(b.prefer, 'prefer'),
				minpoll: b.minpoll === undefined ? NTP_DEFAULTS.minpoll : whole(b.minpoll, 'The minimum poll'),
				maxpoll: b.maxpoll === undefined ? NTP_DEFAULTS.maxpoll : whole(b.maxpoll, 'The maximum poll'),
				nts: bool(b.nts, 'nts'),
				acceptNts: bool(b.acceptNts, 'acceptNts')
			};
		}
		case 'ntp-update': {
			const b = asObject(o, ['action', 'id', 'address', 'burst', 'iburst', 'prefer', 'minpoll', 'maxpoll', 'nts', 'acceptNts']);
			const changes: Partial<NtpDraft> = {};
			if (b.address !== undefined) changes.address = str(b.address, 'The address');
			for (const k of ['burst', 'iburst', 'prefer', 'nts'] as const) if (b[k] !== undefined) changes[k] = bool(b[k], k);
			if (b.minpoll !== undefined) changes.minpoll = whole(b.minpoll, 'The minimum poll');
			if (b.maxpoll !== undefined) changes.maxpoll = whole(b.maxpoll, 'The maximum poll');
			return { action: 'ntp-update', id: whole(b.id, 'The NTP server'), changes, acceptNts: bool(b.acceptNts, 'acceptNts') };
		}
		case 'ntp-delete': {
			const b = asObject(o, ['action', 'id', 'confirm', 'acceptLast']);
			return { action: 'ntp-delete', id: whole(b.id, 'The NTP server'), confirm: str(b.confirm ?? '', 'confirm'), acceptLast: bool(b.acceptLast, 'acceptLast') };
		}
		case 'web-access': {
			const b = asObject(o, ['action', 'httpPort', 'httpsPort', 'httpsRedirect', 'protocols', 'addresses', 'v6addresses', 'allowlist', 'acceptCut']);
			return {
				action: 'web-access',
				httpPort: whole(b.httpPort, 'The HTTP port'),
				httpsPort: whole(b.httpsPort, 'The HTTPS port'),
				httpsRedirect: bool(b.httpsRedirect, 'The HTTPS redirect'),
				protocols: list(b.protocols, 'The TLS versions'),
				addresses: list(b.addresses, 'The IPv4 listen addresses'),
				v6addresses: list(b.v6addresses, 'The IPv6 listen addresses'),
				allowlist: list(b.allowlist ?? [], 'The allow list'),
				acceptCut: bool(b.acceptCut, 'acceptCut')
			};
		}
		default:
			throw new InputError('Unknown system settings action.');
	}
}

/** What the checks need: the page's own read, fresh, and how Remora reaches the server. */
export interface SysState {
	settings: SysSettingsResponse;
	/** The address Remora uses for this server (host, with a port when it is not 443). */
	host: string;
	/** The server is on the Servers page, so Remora can save a new address for it. */
	canSetHost: boolean;
	/** The IP addresses `host` points to now (empty when it could not be worked out). */
	remoraAddresses: string[];
}

const wildcard = (family: 4 | 6) => (family === 4 ? '0.0.0.0' : '::');
const isV6 = (a: string) => a.includes(':');

/** Does the listen list still cover an address Remora reaches the server on? */
export function listenCovers(addresses: readonly string[], v6: readonly string[], reach: readonly string[]): boolean {
	if (addresses.includes(wildcard(4)) || v6.includes(wildcard(6))) {
		// a wildcard of one family only covers that family
		const covered4 = addresses.includes(wildcard(4)) && reach.some((a) => !isV6(a));
		const covered6 = v6.includes(wildcard(6)) && reach.some((a) => isV6(a));
		if (covered4 || covered6) return true;
	}
	return reach.some((a) => (isV6(a) ? v6.map((x) => x.toLowerCase()).includes(a.toLowerCase()) : addresses.includes(a)));
}

const webOf = (g: NonNullable<SysSettingsResponse['general']>): WebAccess => ({ httpPort: g.httpPort, httpsPort: g.httpsPort, httpsRedirect: g.httpsRedirect, protocols: g.protocols, addresses: g.addresses, v6addresses: g.v6addresses, allowlist: g.allowlist });

/** Why the change can't be made, given the state as just read (null: it can). */
export function sysBlocked(input: SysInput, state: SysState): string | null {
	const s = state.settings;
	const g = s.general;
	switch (input.action) {
		case 'locale': {
			if (!g) return 'The current settings could not be read, so nothing is changed.';
			const why =
				(input.timezone !== undefined ? localeProblem('time zone', input.timezone, s.timezones) : null) ?? (input.kbdmap !== undefined ? localeProblem('keyboard layout', input.kbdmap, s.keymaps) : null);
			if (why) return why;
			const changed = (input.timezone !== undefined && input.timezone !== g.timezone) || (input.kbdmap !== undefined && input.kbdmap !== g.kbdmap);
			return changed ? null : 'Nothing to change.';
		}
		case 'switches': {
			if (!g) return 'The current settings could not be read, so nothing is changed.';
			const usage = input.usageCollection !== undefined && input.usageCollection !== g.usageCollection;
			const ds = input.dsAuth !== undefined && input.dsAuth !== g.dsAuth;
			if (!usage && !ds) return 'Nothing to change.';
			if (ds && !input.dsAuth && !input.acceptDsAuthOff) return 'Tick the box: without it, directory users that hold privileges can no longer sign in to TrueNAS or use its API.';
			return null;
		}
		case 'ntp-create': {
			if (!s.ntp) return 'The NTP servers could not be read, so nothing is changed.';
			const why = ntpProblems(input)[0];
			if (why) return why;
			if (s.ntp.length >= MAX_NTP) return `At most ${MAX_NTP} NTP servers.`;
			if (s.ntp.some((n) => n.address.toLowerCase() === input.address.toLowerCase())) return `${input.address} is an NTP server already.`;
			if (input.nts && !input.acceptNts) return 'Tick the box: once one server uses NTS, TrueNAS ignores every server without it, those it gets from DHCP too, and stops adjusting the clock if no NTS server answers.';
			return null;
		}
		case 'ntp-update': {
			if (!s.ntp) return 'The NTP servers could not be read, so nothing is changed.';
			const was = s.ntp.find((n) => n.id === input.id);
			if (!was) return 'That NTP server is gone. Reload the list.';
			const next = { ...ntpDraftOf(was), ...input.changes };
			const why = ntpProblems(next)[0];
			if (why) return why;
			if (ntpChanged(ntpDraftOf(was), next).length === 0) return 'Nothing to change.';
			if (input.changes.address !== undefined && s.ntp.some((n) => n.id !== was.id && n.address.toLowerCase() === next.address.toLowerCase())) return `${next.address} is an NTP server already.`;
			if (next.nts && !was.nts && !input.acceptNts) return 'Tick the box: once one server uses NTS, TrueNAS ignores every server without it, those it gets from DHCP too, and stops adjusting the clock if no NTS server answers.';
			return null;
		}
		case 'ntp-delete': {
			if (!s.ntp) return 'The NTP servers could not be read, so nothing is changed.';
			const was = s.ntp.find((n) => n.id === input.id);
			if (!was) return 'That NTP server is gone. Reload the list.';
			if (input.confirm !== was.address) return `Type the server's address, ${was.address}, to confirm.`;
			if (s.ntp.length === 1 && !input.acceptLast) return 'Tick the box: this is the only NTP server, so the clock is not kept right without one.';
			return null;
		}
		case 'web-access': {
			if (!g) return 'The current settings could not be read, so nothing is changed.';
			const next: WebAccess = { httpPort: input.httpPort, httpsPort: input.httpsPort, httpsRedirect: input.httpsRedirect, protocols: input.protocols, addresses: input.addresses, v6addresses: input.v6addresses, allowlist: input.allowlist };
			const why = webProblems(next, s.addressChoices?.v4 ?? null, s.addressChoices?.v6 ?? null);
			if (why) return why;
			const changed = webChanged(webOf(g), next);
			if (!changed.length) return 'Nothing to change.';
			if (changed.includes('HTTPS port')) {
				if (!state.canSetHost) return "Remora reaches this server at an address from its deployment, which it can't change, so it could not follow a new HTTPS port. Change the port in TrueNAS, or add this server on the Servers page first.";
				if (portOfHost(state.host) !== g.httpsPort) return `Remora connects to ${state.host}, which is not the HTTPS port TrueNAS reports (${g.httpsPort}): it could not follow the change.`;
			}
			if (changed.includes('listen addresses')) {
				if (!state.remoraAddresses.length) return 'Remora could not work out which address it reaches this server on, so it can not check that the listen addresses still cover it.';
				if (!listenCovers(next.addresses, next.v6addresses, state.remoraAddresses)) return `The listen addresses would no longer cover ${state.remoraAddresses.join(' or ')}, the address Remora reaches this server on. Keep it in the list, or use ${wildcard(4)}.`;
			}
			if (changed.some((c) => CUTTING_FIELDS.includes(c)) && !input.acceptCut) {
				return `Tick the box: changing the ${changed.filter((c) => CUTTING_FIELDS.includes(c)).join(', ')} can cut you and Remora off from this server. TrueNAS undoes the change by itself unless Remora can reach the server afterwards.`;
			}
			return null;
		}
	}
}

// ---- running ----------------------------------------------------------------------------------------------------------------

const target = (what: string, server: string) => `${what} on ${server}`;

/** TrueNAS checks that a time server answers and says to "check Force": Remora never sends that, so say what it means here. */
async function ntpCall<T>(call: () => Promise<T>, address: string): Promise<T> {
	try {
		return await call();
	} catch (err) {
		if (err instanceof TrueNASError && /could not be reached/i.test(err.message)) {
			throw new Error(`TrueNAS could not reach ${address}, so nothing was saved. Check the address, and that this server can reach it (DNS and the firewall).`);
		}
		throw err;
	}
}

export async function runSimple(writer: Writer, actor: Actor, input: Exclude<SysInput, { action: 'web-access' }>, state: SysState, server: string): Promise<void> {
	const g = state.settings.general;
	switch (input.action) {
		case 'locale': {
			const p: GeneralUpdateParam = {};
			const fields: string[] = [];
			if (input.timezone !== undefined && input.timezone !== g!.timezone) (p.timezone = input.timezone), fields.push(`time zone ${input.timezone}`);
			if (input.kbdmap !== undefined && input.kbdmap !== g!.kbdmap) (p.kbdmap = input.kbdmap), fields.push(`keyboard layout ${input.kbdmap}`);
			await writer.run(actor, 'system.general.update', [p], target(`set the ${fields.join(' and ')}`, server));
			return;
		}
		case 'switches': {
			const p: GeneralUpdateParam = {};
			const fields: string[] = [];
			if (input.usageCollection !== undefined && input.usageCollection !== g!.usageCollection) (p.usage_collection = input.usageCollection), fields.push(`switch ${input.usageCollection ? 'on' : 'off'} usage data`);
			if (input.dsAuth !== undefined && input.dsAuth !== g!.dsAuth) (p.ds_auth = input.dsAuth), fields.push(`switch ${input.dsAuth ? 'on' : 'off'} directory logins`);
			await writer.run(actor, 'system.general.update', [p], target(fields.join(' and '), server));
			return;
		}
		case 'ntp-create': {
			const p: NtpParam & { address: string } = { address: input.address, burst: input.burst, iburst: input.iburst, prefer: input.prefer, minpoll: input.minpoll, maxpoll: input.maxpoll, nts: input.nts };
			await ntpCall(() => writer.run(actor, 'system.ntpserver.create', [p], target(`add NTP server ${input.address}`, server)), input.address);
			return;
		}
		case 'ntp-update': {
			const was = state.settings.ntp!.find((n) => n.id === input.id)!;
			const p: NtpParam = {};
			const fields = ntpChanged(ntpDraftOf(was), { ...ntpDraftOf(was), ...input.changes });
			for (const f of fields) (p as Record<string, unknown>)[f] = input.changes[f];
			await ntpCall(() => writer.run(actor, 'system.ntpserver.update', [input.id, p], target(`change NTP server ${was.address}: ${fields.join(', ')}`, server)), input.changes.address ?? was.address);
			return;
		}
		case 'ntp-delete': {
			const was = state.settings.ntp!.find((n) => n.id === input.id)!;
			await writer.run(actor, 'system.ntpserver.delete', [input.id], target(`delete NTP server ${was.address}`, server));
			return;
		}
	}
}

export interface WebEnv {
	/** The host Remora connects to now. */
	currentHost: string;
	/** Saves the host for the server (this reconnects it). Throws when it can't. */
	setHost(host: string): Promise<void>;
	/** Waits until the interface at this host and port answers TLS. */
	probe(host: string, timeoutMs: number): Promise<void>;
	/** Resolves when the server's write connection has gone away and come back (or is new), with its writer; throws when that does not happen in time. */
	writerAfterRestart(timeoutMs: number): Promise<Writer>;
	/** The system settings read fresh through the connection that is current now. */
	readGeneral(): Promise<SysSettingsResponse['general']>;
	sleep(ms: number): Promise<void>;
	now(): number;
}

export interface WebTiming {
	rollbackSeconds: number;
	restartDelaySeconds: number;
	probeMs: number;
	reconnectMs: number;
	verifyMs: number;
	pollMs: number;
}

export const WEB_TIMING: WebTiming = { rollbackSeconds: 180, restartDelaySeconds: 5, probeMs: 45_000, reconnectMs: 60_000, verifyMs: 25_000, pollMs: 2500 };

/** What the settings should read back as after the change. */
export function webExpect(next: WebAccess): (g: SysSettingsResponse['general']) => string | null {
	return (g) => {
		if (!g) return 'the settings could not be read';
		const left = webChanged(g, next);
		return left.length ? `${left.join(', ')} not as asked` : null;
	};
}

const transportError = (err: unknown): boolean => err instanceof ConnectionClosedError || err instanceof CallTimeoutError;

export async function runWebAccess(writer: Writer, actor: Actor, input: Extract<SysInput, { action: 'web-access' }>, state: SysState, server: string, env: WebEnv, timing: WebTiming = WEB_TIMING): Promise<void> {
	const g = state.settings.general!;
	const next: WebAccess = { httpPort: input.httpPort, httpsPort: input.httpsPort, httpsRedirect: input.httpsRedirect, protocols: input.protocols, addresses: input.addresses, v6addresses: input.v6addresses, allowlist: input.allowlist };
	const changed = webChanged(webOf(g), next);
	const p: GeneralUpdateParam = {};
	if (changed.includes('HTTPS port')) p.ui_httpsport = next.httpsPort;
	if (changed.includes('HTTP port')) p.ui_port = next.httpPort;
	if (changed.includes('HTTPS redirect')) p.ui_httpsredirect = next.httpsRedirect;
	if (changed.includes('TLS versions')) p.ui_httpsprotocols = next.protocols;
	if (changed.includes('listen addresses')) {
		p.ui_address = next.addresses;
		p.ui_v6address = next.v6addresses;
	}
	if (changed.includes('allow list')) p.ui_allowlist = next.allowlist;
	p.ui_restart_delay = timing.restartDelaySeconds;
	p.rollback_timeout = timing.rollbackSeconds;
	const undoAt = `TrueNAS undoes the change by itself about ${timing.rollbackSeconds} seconds after it was applied unless it is confirmed.`;
	const oldHost = env.currentHost;
	const newHost = changed.includes('HTTPS port') ? hostWithPort(oldHost, next.httpsPort) : oldHost;
	let hostChanged = false;
	const putBack = async (): Promise<string> => {
		if (!hostChanged) return '';
		try {
			await env.setHost(oldHost);
			return ' Remora went back to the old address for this server.';
		} catch {
			return " Remora could not put the old address back: check this server's address on the Servers page.";
		}
	};
	// 1. apply with the roll-back timer (the connection may drop while the interface restarts)
	try {
		await writer.run(actor, 'system.general.update', [p], target(`change the web interface access (${changed.join(', ')}; it restarts in ${timing.restartDelaySeconds} seconds and is undone after ${timing.rollbackSeconds} seconds unless confirmed)`, server));
	} catch (err) {
		if (err instanceof TrueNASError) throw new Error(`TrueNAS did not apply the change: ${err.reason ?? err.message}. Nothing is changed.`);
		if (!transportError(err)) throw err;
	}
	// 2. follow a new HTTPS port
	if (newHost !== oldHost) {
		try {
			await env.probe(newHost, timing.probeMs);
		} catch (err) {
			throw new Error(`The web interface did not answer on the new HTTPS port (${(err as Error).message}). It was not confirmed. ${undoAt}`);
		}
		try {
			await env.setHost(newHost);
			hostChanged = true;
		} catch (err) {
			throw new Error(`Remora could not save the new address (${(err as Error).message}). The change was not confirmed. ${undoAt}`);
		}
	}
	// 3. has the interface restarted and can Remora reach it?
	let ready: Writer;
	try {
		ready = await env.writerAfterRestart(timing.reconnectMs);
	} catch (err) {
		const back = await putBack();
		throw new Error(`Remora could not reach the server after the change (${(err as Error).message}). It was not confirmed. ${undoAt}${back}`);
	}
	// 4. does it read back right?
	const started = env.now();
	let problem: string | null = 'not read yet';
	const expect = webExpect(next);
	while (env.now() - started < timing.verifyMs) {
		try {
			problem = expect(await env.readGeneral());
			if (problem === null) break;
		} catch (err) {
			problem = `the settings could not be read (${(err as Error).message})`;
		}
		await env.sleep(timing.pollMs);
	}
	if (problem !== null) {
		const back = await putBack();
		throw new Error(`The change did not read back right (${problem}). It was not confirmed. ${undoAt}${back}`);
	}
	// 5. confirm, so TrueNAS keeps it
	try {
		await ready.run(actor, 'system.general.checkin', [], target(`confirm the web interface access change (${changed.join(', ')})`, server));
	} catch (err) {
		const back = await putBack();
		throw new Error(`TrueNAS did not take the confirmation (${(err as Error).message}). ${undoAt}${back}`);
	}
}
