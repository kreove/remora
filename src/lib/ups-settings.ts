/**
 * The UPS service settings: types and the pure rules the panel and the server share (user's request 2026-12-20: "UPS and SNMP settings").
 *
 * What a UPS setting can do to a server is serious in both directions: a wrong driver or port means a power cut goes unseen and the server never shuts down, and a trigger that is
 * too eager shuts it down on a blip. So Remora changes only the fields that differ, says what each one means, and wants a tick for what makes a shutdown more likely or may
 * leave the UPS unwatched. **Never offered:** the shutdown command (a command TrueNAS runs as root: shown, changed in TrueNAS), the free-text driver and daemon options and the extra users.
 * TrueNAS's `ups.config` returns the monitor password to the read key as an empty string (seen on both servers), so nothing can be said about it: it is write-only here, and remote monitoring can only be switched on together with a new one.
 */

export type UpsMode = 'MASTER' | 'SLAVE';
export type UpsTrigger = 'LOWBATT' | 'BATT';

export interface UpsSettings {
	/** MASTER controls a UPS on this server; SLAVE watches one on another. */
	mode: UpsMode;
	identifier: string;
	description: string;
	driver: string;
	port: string;
	remoteHost: string;
	remotePort: number;
	/** LOWBATT: shut down when the battery is low. BATT: shut down once on battery for `shutdownTimer` seconds. */
	shutdown: UpsTrigger;
	shutdownTimer: number;
	powerdown: boolean;
	/** Seconds before a lost connection to the UPS is reported; null = TrueNAS's default. */
	noCommWarnTime: number | null;
	hostSync: number;
	remoteMonitor: boolean;
	monitorUser: string;
	/** Shown only: the command TrueNAS runs to shut down (null = the default, poweroff). */
	shutdownCmd: string | null;
	/** Shown only: whether the free-text options are set (the text is never read on). */
	hasExtraOptions: boolean;
}

/** What a person may change. The monitor password travels separately (write-only). */
export type UpsChange = Partial<
	Pick<UpsSettings, 'mode' | 'identifier' | 'description' | 'driver' | 'port' | 'remoteHost' | 'remotePort' | 'shutdown' | 'shutdownTimer' | 'powerdown' | 'noCommWarnTime' | 'hostSync' | 'remoteMonitor' | 'monitorUser'>
>;

export interface UpsChoices {
	/** Driver name to its description. */
	drivers: Record<string, string>;
	ports: string[];
}

export interface UpsSettingsResponse {
	ups: UpsSettings | null;
	choices: UpsChoices | null;
	/** RUNNING, STOPPED, … ; null when it could not be read. */
	state: string | null;
	atBoot: boolean | null;
	problems: string[];
	readAt: number;
}

/** The password every TrueNAS box starts with (refused as a new one). */
export const DEFAULT_MONITOR_PASSWORD = 'fixmepass';

const IDENTIFIER = /^[A-Za-z0-9._-]{1,32}$/;
const MONITOR_USER = /^[A-Za-z0-9._-]{1,32}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$|^[0-9a-fA-F:]+$/;

export function monitorPasswordProblem(p: string): string | null {
	if (p.length < 8 || p.length > 64) return 'The monitor password must be 8 to 64 characters.';
	if (CONTROL.test(p) || /\s/.test(p) || p.includes('#')) return 'The monitor password can not have spaces, control characters or #.';
	if (p === DEFAULT_MONITOR_PASSWORD) return 'That is the password TrueNAS ships with: choose another.';
	return null;
}

/** Only what differs from the current settings (a null no-comm time is a real value: "use the default"). */
export function upsChangeSet(current: UpsSettings, wanted: UpsChange): UpsChange {
	const out: Record<string, unknown> = {};
	const w = wanted as Record<string, unknown>;
	const c = current as unknown as Record<string, unknown>;
	for (const k of Object.keys(w)) if (w[k] !== undefined && w[k] !== c[k]) out[k] = w[k];
	return out as UpsChange;
}

const intIn = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

/** The problems of the values themselves, against what TrueNAS offers. `after` is the settings as they would be once the change is applied. */
export function upsValueProblems(c: UpsChange, after: UpsSettings, choices: UpsChoices | null, monitorPassword?: string): string[] {
	const out: string[] = [];
	if (c.mode !== undefined && c.mode !== 'MASTER' && c.mode !== 'SLAVE') out.push('The mode must be MASTER or SLAVE.');
	if (c.identifier !== undefined && !IDENTIFIER.test(c.identifier)) out.push('The identifier is 1 to 32 letters, digits, dots, hyphens or underscores.');
	if (c.description !== undefined && (c.description.length > 200 || CONTROL.test(c.description))) out.push('The description is at most 200 characters, without control characters.');
	if (c.driver !== undefined && !(choices && Object.hasOwn(choices.drivers, c.driver))) out.push(`TrueNAS does not offer a driver called ${c.driver}.`);
	if (c.port !== undefined && !(choices && choices.ports.includes(c.port))) out.push(`TrueNAS does not offer a port called ${c.port}.`);
	if (c.remoteHost !== undefined && c.remoteHost !== '' && !HOST.test(c.remoteHost)) out.push('The remote host must be a host name or an address.');
	if (c.remotePort !== undefined && !intIn(c.remotePort, 1, 65535)) out.push('The remote port must be a whole number from 1 to 65535.');
	if (c.shutdown !== undefined && c.shutdown !== 'LOWBATT' && c.shutdown !== 'BATT') out.push('The shutdown trigger must be LOWBATT or BATT.');
	if (c.shutdownTimer !== undefined && !intIn(c.shutdownTimer, 0, 86400)) out.push('The shutdown timer is a whole number of seconds from 0 to 86400.');
	if (c.hostSync !== undefined && !intIn(c.hostSync, 0, 3600)) out.push('The wait for other hosts is a whole number of seconds from 0 to 3600.');
	if (c.noCommWarnTime !== undefined && c.noCommWarnTime !== null && !intIn(c.noCommWarnTime, 1, 86400)) out.push('The no-communication warning time is a whole number of seconds from 1 to 86400, or empty for the default.');
	if (c.monitorUser !== undefined && !MONITOR_USER.test(c.monitorUser)) out.push('The monitor user is 1 to 32 letters, digits, dots, hyphens or underscores.');
	if (monitorPassword !== undefined) {
		const p = monitorPasswordProblem(monitorPassword);
		if (p) out.push(p);
	}
	// TrueNAS starts with both empty and then refuses every UPS update (`port: This field is required`, `driver: This field is required`, seen on file02), so both must be chosen in the same change.
	if ((after.driver === '' || after.port === '')) out.push('TrueNAS will not save any UPS setting until a driver and a port are chosen: choose both.');
	if (after.mode === 'SLAVE' && after.remoteHost.trim() === '') out.push('A UPS watched from another server needs that server\'s host name or address.');
	// The monitor account can order a shutdown over the network (NUT's "upsmon master"). TrueNAS does not tell whether its password is still the default one, so opening it to the network
	// needs a new password in the same change.
	if (c.remoteMonitor === true && monitorPassword === undefined) out.push('Remote monitoring opens the monitor account to the network, and it can order this server to shut down. Choose a monitor password in the same change.');
	return out;
}

/** The settings as they would be after the change (without the password). */
export function upsAfter(current: UpsSettings, c: UpsChange): UpsSettings {
	return { ...current, ...(c as Partial<UpsSettings>) };
}

/** A change that makes a shutdown more likely or earlier: the trigger moves to "on battery", or a timer that counts on battery gets shorter. */
export function upsShutsDownSooner(current: UpsSettings, c: UpsChange): boolean {
	const after = { ...current, ...(c as Partial<UpsSettings>) };
	if (c.shutdown === 'BATT' && current.shutdown !== 'BATT') return true;
	if (after.shutdown === 'BATT' && c.shutdownTimer !== undefined && c.shutdownTimer < current.shutdownTimer) return true;
	return false;
}

/** A change to what is watched or how: while the service runs it is restarted, and a wrong driver, port or remote host leaves the server blind to a power cut. */
export function upsRewiresMonitoring(c: UpsChange, newPassword?: string): boolean {
	return (
		c.mode !== undefined ||
		c.identifier !== undefined ||
		c.driver !== undefined ||
		c.port !== undefined ||
		c.remoteHost !== undefined ||
		c.remotePort !== undefined ||
		c.remoteMonitor !== undefined ||
		c.monitorUser !== undefined ||
		newPassword !== undefined
	);
}

export function upsWarnings(current: UpsSettings, c: UpsChange, newPassword?: string): string[] {
	const out: string[] = [];
	const after = { ...current, ...(c as Partial<UpsSettings>) };
	if (c.shutdown === 'BATT') out.push(`The server will shut down once it has been on battery for ${after.shutdownTimer} seconds, however full the battery still is.`);
	if (c.shutdown === 'LOWBATT') out.push('The server will keep running on battery until the UPS reports a low battery, which leaves little time to shut down cleanly on a weak battery.');
	if (c.shutdownTimer !== undefined && after.shutdown === 'BATT' && after.shutdownTimer < 30) out.push(`${after.shutdownTimer} seconds on battery is short: a flicker in the mains could shut the server down.`);
	if (c.shutdownTimer !== undefined && after.shutdown === 'LOWBATT') out.push('The shutdown timer only counts when the trigger is "on battery".');
	if (c.powerdown === true) out.push('The UPS will switch its own outlets off after the server has shut down. Some UPSs do not switch back on by themselves when the mains returns.');
	if (c.mode === 'SLAVE') out.push('This server will only watch a UPS that is connected to another server, and shut down when that server says so. If that server or the network between is down, nothing here sees the power cut.');
	if (c.mode === 'MASTER') out.push('This server will talk to the UPS itself, through the driver and port chosen. The driver and port must really match the UPS, or a power cut goes unseen.');
	if (c.driver !== undefined || c.port !== undefined) out.push('A driver or port that does not match the UPS means the server cannot see it, and will not shut down when the power fails.');
	if (c.remoteMonitor === true) out.push('Other machines on the network will be able to read the UPS status, and (with the monitor account) to order this server to shut down.');
	if (newPassword !== undefined) out.push('The monitor password is saved in TrueNAS and is not shown again.');
	return out;
}
