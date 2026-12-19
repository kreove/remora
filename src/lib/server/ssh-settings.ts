/**
 * SSH service settings (user's request 2026-12-19: "build the SSH service settings"; role SSH_WRITE, which on TrueNAS 27 needs Full Admin, so the setup feature `system` now holds it).
 * One `POST /api/system/ssh {changes, acceptCutOff}` per change; `parseSshSettingsInput` refuses every key it does not know, in the body and in `changes`.
 *
 * Sent, as one object parameter with **only the fields that differ**, not a job: `ssh.update [{tcpport, bindiface, passwordauth, tcpfwd, compression}]`. **Never**: the host keys
 * (`ssh.config` returns them, private halves included; only the fields below are picked from it), the free-text `options`, Kerberos, the password-login groups, the weak ciphers,
 * the SFTP logging (a test asserts the exact shape). The root-login setting of older TrueNAS versions does not exist on 27.
 *
 * Rules, on a fresh read (a part TrueNAS could not answer stops the change): the port is 1-65535 and not another service's; interfaces only from what TrueNAS offers; a change of
 * port or interfaces, or switching password sign-in off, needs a tick that access may end while the service runs.
 */
import { asObject } from './user-writes.ts';
import { InputError } from './shares.ts';
import { sshChangeSet, sshCutsOff, sshValueProblems, type SshChange, type SshSettings, type SshSettingsResponse } from '../ssh-settings.ts';
import type { Actor, Writer } from './writer.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** `ssh.config`, picked field by field: the host keys and the extra options' text never leave. Null when the answer is not a settings object. */
export function toSshSettings(raw: unknown): SshSettings | null {
	const c = obj(raw);
	if (typeof c.tcpport !== 'number' || typeof c.passwordauth !== 'boolean') return null;
	return {
		tcpPort: c.tcpport,
		bindIfaces: strings(c.bindiface),
		passwordAuth: c.passwordauth,
		tcpForwarding: c.tcpfwd === true,
		compression: c.compression === true,
		kerberosAuth: c.kerberosauth === true,
		passwordLoginGroups: strings(c.password_login_groups),
		weakCiphers: strings(c.weak_ciphers),
		hasExtraOptions: typeof c.options === 'string' && c.options.trim() !== ''
	};
}

/** The interfaces TrueNAS offers (`ssh.bindiface_choices` answers an object keyed by interface name). */
export function toInterfaces(raw: unknown): string[] | null {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	return Object.keys(raw as Obj).sort();
}

export interface SshSettingsInput {
	changes: SshChange;
	acceptCutOff: boolean;
}

const KEYS = ['tcpPort', 'bindIfaces', 'passwordAuth', 'tcpForwarding', 'compression'];

export function parseSshSettingsInput(raw: unknown): SshSettingsInput {
	const body = asObject(raw, ['changes', 'acceptCutOff']);
	const c = asObject(body.changes, KEYS);
	const changes: SshChange = {};
	const bool = (v: unknown, what: string): boolean => {
		if (typeof v !== 'boolean') throw new InputError(`${what} must be true or false.`);
		return v;
	};
	if (c.tcpPort !== undefined) {
		if (typeof c.tcpPort !== 'number' || !Number.isInteger(c.tcpPort)) throw new InputError('The port must be a whole number.');
		changes.tcpPort = c.tcpPort;
	}
	if (c.bindIfaces !== undefined) {
		if (!Array.isArray(c.bindIfaces) || c.bindIfaces.some((x) => typeof x !== 'string')) throw new InputError('The interfaces must be a list of text.');
		changes.bindIfaces = (c.bindIfaces as string[]).map((x) => x.trim()).filter((x) => x !== '');
	}
	if (c.passwordAuth !== undefined) changes.passwordAuth = bool(c.passwordAuth, 'The password sign-in setting');
	if (c.tcpForwarding !== undefined) changes.tcpForwarding = bool(c.tcpForwarding, 'The TCP forwarding setting');
	if (c.compression !== undefined) changes.compression = bool(c.compression, 'The compression setting');
	return { changes, acceptCutOff: body.acceptCutOff === undefined ? false : bool(body.acceptCutOff, 'acceptCutOff') };
}

export type SshFacts = Pick<SshSettingsResponse, 'ssh' | 'interfaces' | 'state'>;

/** Why this can't be done now; null when it can. */
export function sshSettingsBlocked(input: SshSettingsInput, facts: SshFacts): string | null {
	if (!facts.ssh || facts.interfaces === null) return 'The SSH settings could not be read, so Remora cannot tell what would change.';
	const changes = sshChangeSet(facts.ssh, input.changes);
	if (Object.keys(changes).length === 0) return 'Nothing to change.';
	const problems = sshValueProblems(changes, facts.interfaces);
	if (problems.length) return problems[0]!;
	if (facts.state === null) return 'Remora could not tell whether the SSH service is running, so it does not change its settings.';
	if (sshCutsOff(changes) && facts.state === 'RUNNING' && !input.acceptCutOff) return 'Tick the box that says access over SSH may end.';
	return null;
}

const LABEL: Record<keyof SshChange, string> = { tcpPort: 'port', bindIfaces: 'interfaces', passwordAuth: 'password sign-in', tcpForwarding: 'TCP forwarding', compression: 'compression' };

/** The one call, with only what differs. The audit target names fields, never values. */
export async function runSshSettings(writer: Writer, actor: Actor, input: SshSettingsInput, facts: SshFacts): Promise<void> {
	const c = sshChangeSet(facts.ssh!, input.changes);
	const params: Record<string, unknown> = {};
	if (c.tcpPort !== undefined) params.tcpport = c.tcpPort;
	if (c.bindIfaces !== undefined) params.bindiface = c.bindIfaces;
	if (c.passwordAuth !== undefined) params.passwordauth = c.passwordAuth;
	if (c.tcpForwarding !== undefined) params.tcpfwd = c.tcpForwarding;
	if (c.compression !== undefined) params.compression = c.compression;
	const fields = (Object.keys(c) as Array<keyof SshChange>).map((k) => LABEL[k]).join(', ');
	await writer.run(actor, 'ssh.update', [params], `change the SSH service settings (${fields})`);
}
