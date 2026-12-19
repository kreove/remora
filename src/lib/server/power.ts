/**
 * Power controls (user's OK 2026-12-10): restart or shut a TrueNAS server down from Remora.
 *
 * `system.reboot` and `system.shutdown` need a TrueNAS full administrator, which neither of Remora's two keys is and never will be, so
 * the person types an administrator's login for each action (the same way the server setup asks for one). What keeps this safe:
 * - The login lives in one `BootstrapSession` with the power allowlist (`isPowerMethod`): no retries, the certificate is checked before
 *   the password is sent, closed at the end, and the password and one-time code are never stored, logged, audited or put in a message.
 * - Exactly one call: `system.reboot` or `system.shutdown` as `[reason, {delay: 10}]`, nothing else (the delay lets the answer and the
 *   audit entry come back before the server goes down).
 * - The server's host name is typed again to confirm, the account must really hold FULL_ADMIN, and the audit entry is written first
 *   (if it can't be, nothing is sent). A refused attempt is audited too.
 */
import { audit, AuditUnavailable } from './audit.ts';
import { InputError } from './shares.ts';
import { toKeyReport } from './server-check.ts';
import { API_VERSION } from '../api/generated/index.ts';
import { BootstrapError, BootstrapSession, type AdminLogin } from './truenas/bootstrap-session.ts';
import { apiUrl, ConfigError, parseConfig } from './truenas/config.ts';
import type { Actor } from './writer.ts';

export type PowerAction = 'reboot' | 'shutdown';

export interface PowerInput {
	action: PowerAction;
	/** The server's host name, typed again. */
	confirm: string;
	admin: AdminLogin;
}

/** Seconds TrueNAS waits before acting, so this request is answered and audited first. */
export const POWER_DELAY_SECONDS = 10;

/** An error whose message is safe to show (never contains the login). */
export class PowerError extends Error {
	override name = 'PowerError';
}

export function parseAdminLogin(raw: unknown): AdminLogin {
	const a = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const extra = Object.keys(a).filter((k) => !['username', 'password', 'otp'].includes(k));
	if (extra.length) throw new InputError(`Not accepted here: ${extra.join(', ')}.`);
	const username = typeof a.username === 'string' ? a.username.trim() : '';
	const password = typeof a.password === 'string' ? a.password : '';
	const otp = typeof a.otp === 'string' ? a.otp.replace(/\s/g, '') : '';
	if (!username || username.length > 64 || /[\u0000-\u001f\u007f]/.test(username)) throw new InputError("Give the administrator's user name.");
	if (!password || password.length > 1024) throw new InputError("Give the administrator's password.");
	if (otp && !/^[0-9]{6,8}$/.test(otp)) throw new InputError('The one-time code is 6 to 8 digits.');
	return { username, password, ...(otp ? { otp } : {}) };
}

/** The login where it may be left out (a replication whose SSH connection already exists never sends it): absent is null, anything given is parsed strictly. */
export function parseOptionalAdminLogin(raw: unknown): AdminLogin | null {
	if (raw === undefined || raw === null) return null;
	return parseAdminLogin(raw);
}

/** Strict: only these keys, and only these two actions. */
export function parsePowerInput(raw: unknown): PowerInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('The request body must be a JSON object.');
	const b = raw as Record<string, unknown>;
	const extra = Object.keys(b).filter((k) => !['action', 'confirm', 'admin'].includes(k));
	if (extra.length) throw new InputError(`Not accepted here: ${extra.join(', ')}.`);
	if (b.action !== 'reboot' && b.action !== 'shutdown') throw new InputError('Pick restart or shut down.');
	if (b.confirm !== undefined && typeof b.confirm !== 'string') throw new InputError("Type the server's name to confirm.");
	return { action: b.action, confirm: typeof b.confirm === 'string' ? b.confirm.trim() : '', admin: parseAdminLogin(b.admin) };
}

/** Why this must not go ahead, or null. The server's name comes from TrueNAS (what the page shows), never from the request. */
export function powerBlocked(input: PowerInput, hostname: string | null): string | null {
	if (!hostname) return 'Remora does not know this server\'s name yet: wait until it is connected.';
	if (input.confirm !== hostname) return `Type the server's name, ${hostname}, to confirm.`;
	return null;
}

export function powerMethod(action: PowerAction): 'system.reboot' | 'system.shutdown' {
	return action === 'reboot' ? 'system.reboot' : 'system.shutdown';
}

/** The call's parameters: a reason (TrueNAS wants one and keeps it in its own log) and the delay, nothing else. */
export function powerParams(action: PowerAction, actor: Actor): unknown[] {
	const who = actor.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80) || 'an administrator';
	return [`${action === 'reboot' ? 'Restart' : 'Shutdown'} requested from Remora by ${who}`, { delay: POWER_DELAY_SECONDS }];
}

export type OpenPowerSession = (target: { host: string; fingerprint: string }, login: AdminLogin) => Promise<BootstrapSession>;

const openSession: OpenPowerSession = async (target, login) => {
	let cfg;
	try {
		cfg = parseConfig({ TRUENAS_HOST: target.host, TRUENAS_API_KEY: 'placeholder-not-used', TRUENAS_TLS_FINGERPRINT: target.fingerprint || undefined });
	} catch (err) {
		throw new PowerError(err instanceof ConfigError ? err.message : 'The host is not valid.');
	}
	try {
		return await BootstrapSession.open({ url: apiUrl(cfg.host, API_VERSION), tls: cfg.tls, purpose: 'power' }, login);
	} catch (err) {
		throw new PowerError(err instanceof BootstrapError ? err.message : 'Could not connect to the server.');
	}
};

export interface PowerRun {
	actor: Actor;
	/** The Remora server id; entries for any server but the primary are stamped with it. */
	serverId: string;
	primary: boolean;
	hostname: string;
	target: { host: string; fingerprint: string };
	input: PowerInput;
	open?: OpenPowerSession;
}

/** Logs in once, checks the account is a full administrator, audits, sends the one call, logs out. Throws PowerError with a safe message. */
export async function runPower(run: PowerRun): Promise<void> {
	const { actor, input, hostname } = run;
	const base = {
		user: actor,
		method: powerMethod(input.action),
		action: input.action === 'reboot' ? 'restart server' : 'shut down server',
		target: `${input.action === 'reboot' ? 'restart' : 'shut down'} ${hostname} in ${POWER_DELAY_SECONDS} seconds (as administrator ${input.admin.username})`,
		...(run.primary ? {} : { server: run.serverId })
	};
	const failed = (message: string): never => {
		try {
			audit({ ...base, outcome: 'failed', error: message.slice(0, 400) });
		} catch {
			// still on stdout
		}
		throw new PowerError(message);
	};
	let session: BootstrapSession;
	try {
		session = await (run.open ?? openSession)(run.target, input.admin);
	} catch (err) {
		return failed(err instanceof PowerError || err instanceof BootstrapError ? err.message : 'Could not connect to the server.');
	}
	try {
		const me = toKeyReport(await session.call('auth.me', []));
		if (!me.roles.includes('FULL_ADMIN')) return failed(`${me.user} is not a full administrator on this server: TrueNAS only lets a full administrator restart or shut it down.`);
		try {
			audit({ ...base, outcome: 'requested' });
		} catch (err) {
			if (err instanceof AuditUnavailable) throw new PowerError(`Stopped: ${err.message}`);
			throw err;
		}
		try {
			await session.call(base.method, powerParams(input.action, actor));
		} catch (err) {
			return failed(err instanceof BootstrapError ? err.message : 'The call failed.');
		}
		audit({ ...base, outcome: 'ok' });
	} catch (err) {
		if (err instanceof PowerError) throw err;
		return failed(err instanceof BootstrapError ? err.message : 'The call failed.');
	} finally {
		await session.close();
	}
}
