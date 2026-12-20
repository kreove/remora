/**
 * UPS service settings (user's request 2026-12-20: "UPS and SNMP settings"; role SYSTEM_GENERAL_WRITE, which the setup feature `system` already holds).
 * One `POST /api/system/ups {changes, monitorPassword?, acceptEarlierShutdown, acceptRestart}` per change; `parseUpsSettingsInput` refuses every key it does not know, in the body and in `changes`.
 *
 * Sent, as one object parameter with **only the fields that differ**, not a job: `ups.update [{mode, identifier, description, driver, port, remotehost, remoteport, shutdown, shutdowntimer,
 * powerdown, nocommwarntime, hostsync, rmonitor, monuser, monpwd}]`. **Never**: the shutdown command (TrueNAS runs it as root), `options`, `optionsupsd`, `extrausers` (free text that goes
 * into the daemon's configuration); `ups.config` also returns the monitor password (empty for the read key), so only fields are picked from it and the password never leaves (a test asserts the
 * exact shape and that no secret comes out).
 *
 * Rules, on a fresh read (a part TrueNAS could not answer stops the change): values as in `lib/ups-settings.ts`; driver and port only from what TrueNAS offers; a UPS watched from another server
 * needs that server's host; remote monitoring can only be switched on together with a new monitor password (the monitor account can order a shutdown over the network, and TrueNAS does not say whether its password is still the default). Two ticks:
 * `acceptEarlierShutdown` for a change that makes a shutdown more likely (trigger to "on battery", a shorter timer on battery), and `acceptRestart`, while the service runs, for a change to what is
 * watched or how (mode, driver, port, identifier, remote host or port, remote monitoring, monitor account): TrueNAS restarts the service, and a wrong value leaves the server blind to a power cut.
 * The monitor password is passed to `Writer.run` as `redact` and is in no audit line.
 */
import { asObject } from './user-writes.ts';
import { InputError } from './shares.ts';
import {
	upsAfter,
	upsChangeSet,
	upsRewiresMonitoring,
	upsShutsDownSooner,
	upsValueProblems,
	type UpsChange,
	type UpsChoices,
	type UpsMode,
	type UpsSettings,
	type UpsSettingsResponse,
	type UpsTrigger
} from '../ups-settings.ts';
import type { Actor, Writer } from './writer.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const int = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** `ups.config`, picked field by field: the monitor password, the extra options' text and the extra users never leave. Null when the answer is not a settings object. */
export function toUpsSettings(raw: unknown): UpsSettings | null {
	const c = obj(raw);
	if ((c.mode !== 'MASTER' && c.mode !== 'SLAVE') || (c.shutdown !== 'LOWBATT' && c.shutdown !== 'BATT')) return null;
	const nocomm = c.nocommwarntime;
	return {
		mode: c.mode as UpsMode,
		identifier: str(c.identifier),
		description: str(c.description),
		driver: str(c.driver),
		port: str(c.port),
		remoteHost: str(c.remotehost),
		remotePort: int(c.remoteport, 3493),
		shutdown: c.shutdown as UpsTrigger,
		shutdownTimer: int(c.shutdowntimer, 30),
		powerdown: c.powerdown === true,
		noCommWarnTime: typeof nocomm === 'number' ? nocomm : null,
		hostSync: int(c.hostsync, 15),
		remoteMonitor: c.rmonitor === true,
		monitorUser: str(c.monuser),
		shutdownCmd: typeof c.shutdowncmd === 'string' && c.shutdowncmd.trim() !== '' ? c.shutdowncmd : null,
		hasExtraOptions: [c.options, c.optionsupsd, c.extrausers].some((x) => typeof x === 'string' && x.trim() !== '')
	};
}

/** The drivers (`ups.driver_choices`: an object of name to description) and ports (`ups.port_choices`: a list) TrueNAS offers. */
export function toUpsChoices(drivers: unknown, ports: unknown): UpsChoices | null {
	if (!drivers || typeof drivers !== 'object' || Array.isArray(drivers) || !Array.isArray(ports)) return null;
	const d: Record<string, string> = {};
	for (const [k, v] of Object.entries(drivers as Obj)) d[k] = typeof v === 'string' ? v : k;
	return { drivers: d, ports: ports.filter((p): p is string => typeof p === 'string') };
}

export interface UpsSettingsInput {
	changes: UpsChange;
	monitorPassword?: string;
	acceptEarlierShutdown: boolean;
	acceptRestart: boolean;
}

const KEYS = ['mode', 'identifier', 'description', 'driver', 'port', 'remoteHost', 'remotePort', 'shutdown', 'shutdownTimer', 'powerdown', 'noCommWarnTime', 'hostSync', 'remoteMonitor', 'monitorUser'];

export function parseUpsSettingsInput(raw: unknown): UpsSettingsInput {
	const body = asObject(raw, ['changes', 'monitorPassword', 'acceptEarlierShutdown', 'acceptRestart']);
	const c = asObject(body.changes ?? {}, KEYS);
	const changes: Record<string, unknown> = {};
	const text = (k: string, what: string): void => {
		if (c[k] === undefined) return;
		if (typeof c[k] !== 'string') throw new InputError(`${what} must be text.`);
		changes[k] = (c[k] as string).trim();
	};
	const num = (k: string, what: string, nullable = false): void => {
		if (c[k] === undefined) return;
		if (nullable && c[k] === null) {
			changes[k] = null;
			return;
		}
		if (typeof c[k] !== 'number' || !Number.isInteger(c[k])) throw new InputError(`${what} must be a whole number.`);
		changes[k] = c[k];
	};
	const bool = (k: string, what: string): void => {
		if (c[k] === undefined) return;
		if (typeof c[k] !== 'boolean') throw new InputError(`${what} must be true or false.`);
		changes[k] = c[k];
	};
	for (const k of ['identifier', 'description', 'driver', 'port', 'remoteHost', 'monitorUser']) text(k, `The ${k}`);
	if (c.mode !== undefined) {
		if (c.mode !== 'MASTER' && c.mode !== 'SLAVE') throw new InputError('The mode must be MASTER or SLAVE.');
		changes.mode = c.mode;
	}
	if (c.shutdown !== undefined) {
		if (c.shutdown !== 'LOWBATT' && c.shutdown !== 'BATT') throw new InputError('The shutdown trigger must be LOWBATT or BATT.');
		changes.shutdown = c.shutdown;
	}
	num('remotePort', 'The remote port');
	num('shutdownTimer', 'The shutdown timer');
	num('hostSync', 'The wait for other hosts');
	num('noCommWarnTime', 'The warning time', true);
	bool('powerdown', 'The power-down setting');
	bool('remoteMonitor', 'The remote monitoring setting');
	const out: UpsSettingsInput = { changes: changes as UpsChange, acceptEarlierShutdown: false, acceptRestart: false };
	if (body.monitorPassword !== undefined) {
		if (typeof body.monitorPassword !== 'string') throw new InputError('The monitor password must be text.');
		out.monitorPassword = body.monitorPassword;
	}
	for (const k of ['acceptEarlierShutdown', 'acceptRestart'] as const) {
		if (body[k] === undefined) continue;
		if (typeof body[k] !== 'boolean') throw new InputError(`${k} must be true or false.`);
		out[k] = body[k] as boolean;
	}
	return out;
}

export type UpsFacts = Pick<UpsSettingsResponse, 'ups' | 'choices' | 'state'>;

/** Why this can't be done now; null when it can. */
export function upsSettingsBlocked(input: UpsSettingsInput, facts: UpsFacts): string | null {
	if (!facts.ups || !facts.choices) return 'The UPS settings could not be read, so Remora cannot tell what would change.';
	const changes = upsChangeSet(facts.ups, input.changes);
	if (Object.keys(changes).length === 0 && input.monitorPassword === undefined) return 'Nothing to change.';
	const problems = upsValueProblems(changes, upsAfter(facts.ups, changes), facts.choices, input.monitorPassword);
	if (problems.length) return problems[0]!;
	if (facts.state === null) return 'Remora could not tell whether the UPS service is running, so it does not change its settings.';
	if (upsShutsDownSooner(facts.ups, changes) && !input.acceptEarlierShutdown) return 'Tick the box that says the server may shut down sooner.';
	if (facts.state === 'RUNNING' && upsRewiresMonitoring(changes, input.monitorPassword) && !input.acceptRestart) return 'Tick the box that says the UPS service restarts and a wrong value leaves the server blind to a power cut.';
	return null;
}

const LABEL: Record<string, string> = {
	mode: 'mode',
	identifier: 'identifier',
	description: 'description',
	driver: 'driver',
	port: 'port',
	remoteHost: 'remote host',
	remotePort: 'remote port',
	shutdown: 'shutdown trigger',
	shutdownTimer: 'shutdown timer',
	powerdown: 'power down the UPS',
	noCommWarnTime: 'no-communication warning',
	hostSync: 'wait for other hosts',
	remoteMonitor: 'remote monitoring',
	monitorUser: 'monitor user'
};
const FIELD: Record<string, string> = {
	mode: 'mode',
	identifier: 'identifier',
	description: 'description',
	driver: 'driver',
	port: 'port',
	remoteHost: 'remotehost',
	remotePort: 'remoteport',
	shutdown: 'shutdown',
	shutdownTimer: 'shutdowntimer',
	powerdown: 'powerdown',
	noCommWarnTime: 'nocommwarntime',
	hostSync: 'hostsync',
	remoteMonitor: 'rmonitor',
	monitorUser: 'monuser'
};

/** The one call, with only what differs. The audit target names fields, never values. */
export async function runUpsSettings(writer: Writer, actor: Actor, input: UpsSettingsInput, facts: UpsFacts): Promise<void> {
	const c = upsChangeSet(facts.ups!, input.changes) as Record<string, unknown>;
	const params: Record<string, unknown> = {};
	for (const k of Object.keys(c)) params[FIELD[k]!] = c[k];
	const names = Object.keys(c).map((k) => LABEL[k]!);
	if (input.monitorPassword !== undefined) {
		params.monpwd = input.monitorPassword;
		names.push('monitor password');
	}
	await writer.run(actor, 'ups.update', [params] as never, `change the UPS service settings (${names.join(', ')})`, input.monitorPassword !== undefined ? [input.monitorPassword] : []);
}
