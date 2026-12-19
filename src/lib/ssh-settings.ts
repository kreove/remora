/**
 * The SSH service settings: types and the pure rules the panel, the dialog and the server share. Only a short, chosen set can be changed (see server/ssh-settings.ts).
 * TrueNAS's `ssh.config` also holds the host's private keys: nothing here (and nothing that reaches the browser) has any of that.
 */

export interface SshSettings {
	tcpPort: number;
	/** Interface names SSH listens on; empty = every interface. */
	bindIfaces: string[];
	passwordAuth: boolean;
	tcpForwarding: boolean;
	compression: boolean;
	/** Shown only. */
	kerberosAuth: boolean;
	/** Groups allowed to sign in with a password; shown only. */
	passwordLoginGroups: string[];
	/** Old ciphers switched on for legacy clients; shown only. */
	weakCiphers: string[];
	/** Whether free-text extra options are set (the text itself is never read on). */
	hasExtraOptions: boolean;
}

/** What a person may change. */
export type SshChange = Partial<Pick<SshSettings, 'tcpPort' | 'bindIfaces' | 'passwordAuth' | 'tcpForwarding' | 'compression'>>;

export interface SshSettingsResponse {
	ssh: SshSettings | null;
	/** The interfaces TrueNAS offers to listen on (null: could not be read). */
	interfaces: string[] | null;
	/** RUNNING, STOPPED, … ; null when it could not be read. */
	state: string | null;
	atBoot: boolean | null;
	problems: string[];
	readAt: number;
}

/** Ports other services use on a TrueNAS box (SSH itself is 22 by default, and a replication to this server follows whatever port is set). */
export const SSH_RESERVED_PORTS: readonly number[] = [25, 53, 80, 111, 139, 443, 445, 2049, 3260, 4420, 9000];

export function sshPortProblem(port: number): string | null {
	if (!Number.isInteger(port) || port < 1 || port > 65535) return 'The port must be a whole number from 1 to 65535.';
	if (SSH_RESERVED_PORTS.includes(port)) return `Port ${port} is used by another service.`;
	return null;
}

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i]);

/** Only what differs from the current settings. */
export function sshChangeSet(current: SshSettings, wanted: SshChange): SshChange {
	const out: SshChange = {};
	if (wanted.tcpPort !== undefined && wanted.tcpPort !== current.tcpPort) out.tcpPort = wanted.tcpPort;
	if (wanted.bindIfaces !== undefined && !same(wanted.bindIfaces, current.bindIfaces)) out.bindIfaces = [...wanted.bindIfaces];
	if (wanted.passwordAuth !== undefined && wanted.passwordAuth !== current.passwordAuth) out.passwordAuth = wanted.passwordAuth;
	if (wanted.tcpForwarding !== undefined && wanted.tcpForwarding !== current.tcpForwarding) out.tcpForwarding = wanted.tcpForwarding;
	if (wanted.compression !== undefined && wanted.compression !== current.compression) out.compression = wanted.compression;
	return out;
}

export function sshValueProblems(c: SshChange, interfaces: readonly string[] | null): string[] {
	const out: string[] = [];
	if (c.tcpPort !== undefined) {
		const p = sshPortProblem(c.tcpPort);
		if (p) out.push(p);
	}
	if (c.bindIfaces !== undefined) {
		const bad = c.bindIfaces.filter((i) => !(interfaces ?? []).includes(i));
		if (bad.length) out.push(`TrueNAS does not offer ${bad.join(', ')} to listen on.`);
	}
	return out;
}

/** A change that can end people's or other servers' access: the port, the interfaces, or switching password sign-in off. */
export function sshCutsOff(c: SshChange): boolean {
	return c.tcpPort !== undefined || c.bindIfaces !== undefined || c.passwordAuth === false;
}

export function sshWarnings(c: SshChange, current: SshSettings): string[] {
	const out: string[] = [];
	if (c.tcpPort !== undefined) {
		out.push(`Everything that connects to port ${current.tcpPort} stops working until it is told the new port: your SSH clients, backup jobs, and replication from another server (Remora's SSH connections between servers name the port too).`);
	}
	if (c.bindIfaces !== undefined) out.push('SSH only answers on the interfaces chosen. If you reach the server through one left out, you lose your shell.');
	if (c.passwordAuth === false) out.push('Nobody can sign in with a password any more. Make sure every account that needs SSH has a public key first, or you lose your shell.');
	if (c.passwordAuth === true) out.push('Password sign-in is open to anyone who can reach the port and guess a password. Prefer public keys.');
	if (c.tcpForwarding === true) out.push('TCP forwarding lets an SSH user reach other machines through this server, as a tunnel.');
	return out;
}
