/**
 * The SMB and NFS service settings (the global settings of the two file-sharing services, not the shares): types and the pure rules the page, the dialog and the server share.
 * Only a deliberately small set can be changed (see server/share-settings.ts); the rest is shown or left to TrueNAS. Nothing here is secret.
 */

export const SMB_PROTOCOLS = ['SMB1', 'SMB2', 'SMB3'] as const;
export type SmbProtocol = (typeof SMB_PROTOCOLS)[number];
export const SMB_ENCRYPTION = ['DEFAULT', 'NEGOTIATE', 'DESIRED', 'REQUIRED'] as const;
export type SmbEncryption = (typeof SMB_ENCRYPTION)[number];
export const NFS_PROTOCOLS = ['NFSV3', 'NFSV4'] as const;
export type NfsProtocol = (typeof NFS_PROTOCOLS)[number];

export const SMB_PROTOCOL_LABEL: Record<SmbProtocol, string> = {
	SMB1: 'SMB 1 and newer (old clients; not recommended)',
	SMB2: 'SMB 2 and newer (the default)',
	SMB3: 'SMB 3 only (modern clients)'
};
export const SMB_ENCRYPTION_LABEL: Record<SmbEncryption, string> = {
	DEFAULT: "TrueNAS's default (same as negotiate)",
	NEGOTIATE: 'Negotiate: encrypt only when the client asks',
	DESIRED: 'Desired: encrypt for every client that can',
	REQUIRED: 'Required: clients that cannot encrypt are refused'
};
export const NFS_PROTOCOL_LABEL: Record<NfsProtocol, string> = { NFSV3: 'NFS 3', NFSV4: 'NFS 4' };

export interface SmbSettings {
	netbiosname: string;
	workgroup: string;
	description: string;
	minimumProtocol: SmbProtocol;
	encryption: SmbEncryption;
	/** Apple extensions (needed for Time Machine). */
	aapl: boolean;
	localmaster: boolean;
	multichannel: boolean;
	/** Empty = every address. */
	bindip: string[];
	/** Shown only: the very insecure NTLMv1 sign-in. Remora never turns it on. */
	ntlmv1: boolean;
}

export interface NfsSettings {
	protocols: NfsProtocol[];
	/** Empty = every address. */
	bindip: string[];
	/** Fixed ports for the helper services; null = TrueNAS picks. */
	mountdPort: number | null;
	rpcstatdPort: number | null;
	rpclockdPort: number | null;
	userdManageGids: boolean;
	/** Shown only. */
	allowNonroot: boolean;
	krbRequired: boolean;
}

/** The fields of each that a person may change. */
export type SmbChange = Partial<Pick<SmbSettings, 'netbiosname' | 'workgroup' | 'description' | 'minimumProtocol' | 'encryption' | 'aapl' | 'localmaster' | 'multichannel' | 'bindip'>>;
export type NfsChange = Partial<Pick<NfsSettings, 'protocols' | 'bindip' | 'mountdPort' | 'rpcstatdPort' | 'rpclockdPort' | 'userdManageGids'>>;

export interface ServiceFacts {
	/** RUNNING, STOPPED, … */
	state: string | null;
	/** Starts at boot. */
	enabled: boolean | null;
}

export interface ShareSettingsResponse {
	smb: SmbSettings | null;
	nfs: NfsSettings | null;
	/** The addresses TrueNAS offers to listen on (null: could not be read). */
	smbAddresses: string[] | null;
	nfsAddresses: string[] | null;
	smbService: ServiceFacts;
	nfsService: ServiceFacts;
	/** Bound to a directory (Active Directory, IPA, LDAP); null when that could not be read. */
	directoryBound: boolean | null;
	problems: string[];
	readAt: number;
}

// --- rules ---

/** A NetBIOS name or workgroup: at most 15 characters, letters, digits and `. _ -`, starting with a letter or digit. (Narrower than Samba allows, on purpose.) */
export const NETBIOS_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,14}$/;

export function netbiosProblem(value: string, what: 'The NetBIOS name' | 'The workgroup'): string | null {
	if (value.trim() === '') return `${what} can not be empty.`;
	if (!NETBIOS_NAME.test(value)) return `${what} is at most 15 characters: letters, digits and . _ - only, starting with a letter or digit.`;
	return null;
}

export function descriptionProblem(value: string): string | null {
	// eslint-disable-next-line no-control-regex
	if (/[\u0000-\u001f\u007f]/.test(value)) return 'The description can not hold control characters.';
	if (value.length > 255) return 'The description is at most 255 characters.';
	return null;
}

/** Ports other services use on a TrueNAS box; a helper port may not be one of them. */
export const RESERVED_PORTS: readonly number[] = [22, 25, 53, 80, 111, 139, 443, 445, 2049, 3260, 4420, 9000];

export function portProblem(value: number | null, what: string): string | null {
	if (value === null) return null;
	if (!Number.isInteger(value) || value < 1 || value > 65535) return `${what} must be a port from 1 to 65535, or empty to let TrueNAS choose.`;
	if (RESERVED_PORTS.includes(value)) return `${what}: port ${value} is used by another service.`;
	return null;
}

/** Every problem with the three fixed ports (each valid, and no two the same). */
export function nfsPortProblems(ports: { mountdPort: number | null; rpcstatdPort: number | null; rpclockdPort: number | null }): string[] {
	const out: string[] = [];
	const p1 = portProblem(ports.mountdPort, 'The mountd port');
	const p2 = portProblem(ports.rpcstatdPort, 'The statd port');
	const p3 = portProblem(ports.rpclockdPort, 'The lockd port');
	for (const p of [p1, p2, p3]) if (p) out.push(p);
	const set = [ports.mountdPort, ports.rpcstatdPort, ports.rpclockdPort].filter((p): p is number => p !== null);
	if (new Set(set).size !== set.length) out.push('Each helper service needs its own port.');
	return out;
}

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i]);

/** Only what differs from the current settings. */
export function smbChangeSet(current: SmbSettings, wanted: SmbChange): SmbChange {
	const out: SmbChange = {};
	if (wanted.netbiosname !== undefined && wanted.netbiosname !== current.netbiosname) out.netbiosname = wanted.netbiosname;
	if (wanted.workgroup !== undefined && wanted.workgroup !== current.workgroup) out.workgroup = wanted.workgroup;
	if (wanted.description !== undefined && wanted.description !== current.description) out.description = wanted.description;
	if (wanted.minimumProtocol !== undefined && wanted.minimumProtocol !== current.minimumProtocol) out.minimumProtocol = wanted.minimumProtocol;
	if (wanted.encryption !== undefined && wanted.encryption !== current.encryption) out.encryption = wanted.encryption;
	if (wanted.aapl !== undefined && wanted.aapl !== current.aapl) out.aapl = wanted.aapl;
	if (wanted.localmaster !== undefined && wanted.localmaster !== current.localmaster) out.localmaster = wanted.localmaster;
	if (wanted.multichannel !== undefined && wanted.multichannel !== current.multichannel) out.multichannel = wanted.multichannel;
	if (wanted.bindip !== undefined && !same(wanted.bindip, current.bindip)) out.bindip = [...wanted.bindip];
	return out;
}

export function nfsChangeSet(current: NfsSettings, wanted: NfsChange): NfsChange {
	const out: NfsChange = {};
	if (wanted.protocols !== undefined && !same(wanted.protocols, current.protocols)) out.protocols = [...wanted.protocols];
	if (wanted.bindip !== undefined && !same(wanted.bindip, current.bindip)) out.bindip = [...wanted.bindip];
	if (wanted.mountdPort !== undefined && wanted.mountdPort !== current.mountdPort) out.mountdPort = wanted.mountdPort;
	if (wanted.rpcstatdPort !== undefined && wanted.rpcstatdPort !== current.rpcstatdPort) out.rpcstatdPort = wanted.rpcstatdPort;
	if (wanted.rpclockdPort !== undefined && wanted.rpclockdPort !== current.rpclockdPort) out.rpclockdPort = wanted.rpclockdPort;
	if (wanted.userdManageGids !== undefined && wanted.userdManageGids !== current.userdManageGids) out.userdManageGids = wanted.userdManageGids;
	return out;
}

/** Problems with the values themselves (not with the state of the server). */
export function smbValueProblems(c: SmbChange, addresses: readonly string[] | null): string[] {
	const out: string[] = [];
	if (c.netbiosname !== undefined) {
		const p = netbiosProblem(c.netbiosname, 'The NetBIOS name');
		if (p) out.push(p);
	}
	if (c.workgroup !== undefined) {
		const p = netbiosProblem(c.workgroup, 'The workgroup');
		if (p) out.push(p);
	}
	if (c.description !== undefined) {
		const p = descriptionProblem(c.description);
		if (p) out.push(p);
	}
	if (c.bindip !== undefined) {
		const bad = c.bindip.filter((ip) => !(addresses ?? []).includes(ip));
		if (bad.length) out.push(`TrueNAS does not offer ${bad.join(', ')} to listen on.`);
	}
	return out;
}

export function nfsValueProblems(c: NfsChange, current: NfsSettings, addresses: readonly string[] | null): string[] {
	const out: string[] = [];
	if (c.protocols !== undefined && c.protocols.length === 0) out.push('Pick at least one NFS version.');
	if (c.bindip !== undefined) {
		const bad = c.bindip.filter((ip) => !(addresses ?? []).includes(ip));
		if (bad.length) out.push(`TrueNAS does not offer ${bad.join(', ')} to listen on.`);
	}
	out.push(
		...nfsPortProblems({
			mountdPort: c.mountdPort === undefined ? current.mountdPort : c.mountdPort,
			rpcstatdPort: c.rpcstatdPort === undefined ? current.rpcstatdPort : c.rpcstatdPort,
			rpclockdPort: c.rpclockdPort === undefined ? current.rpclockdPort : c.rpclockdPort
		})
	);
	return out;
}

/** An SMB change that can end connections that are open now (everything but the description). */
export function smbDisruptive(c: SmbChange): boolean {
	return Object.keys(c).some((k) => k !== 'description');
}

/** What a change to the SMB settings means to people connected, for the dialog and the confirmation. */
export function smbWarnings(c: SmbChange): string[] {
	const out: string[] = [];
	if (c.minimumProtocol === 'SMB1') out.push('SMB 1 is old and insecure: it has known weaknesses and is switched off by default for good reason. Use it only for a device that can do nothing newer.');
	if (c.minimumProtocol === 'SMB3') out.push('Clients that only speak SMB 2 (older Windows, some NAS and media devices) can no longer connect.');
	if (c.encryption === 'REQUIRED') out.push('Clients that cannot encrypt (older systems, many media players) are refused.');
	if (c.bindip !== undefined) out.push('Clients can only connect through the addresses chosen. If everyone reaches the server through an address left out, they lose it.');
	if (c.netbiosname !== undefined) out.push('Other computers find this server by the NetBIOS name: shortcuts and mapped drives that use the old name stop working.');
	return out;
}

export function nfsWarnings(c: NfsChange, current: NfsSettings): string[] {
	const out: string[] = ['TrueNAS restarts the NFS service for any of these changes. Every NFS client pauses until it is back, and the NFSv4 grace period can make that up to about 90 seconds. Remora\'s own Files page and your cluster\'s storage are NFS clients.'];
	if (c.protocols !== undefined) {
		const dropped = current.protocols.filter((p) => !c.protocols!.includes(p));
		if (dropped.length) out.push(`${dropped.map((p) => NFS_PROTOCOL_LABEL[p]).join(' and ')} stops being offered: clients that use it can no longer mount.`);
	}
	if (c.bindip !== undefined) out.push('NFS only answers on the addresses chosen. Clients that mount through an address left out lose their mounts, Remora\'s Files page included if its volume uses one.');
	if (c.mountdPort !== undefined || c.rpcstatdPort !== undefined || c.rpclockdPort !== undefined) out.push('A firewall between the clients and this server must allow the helper ports chosen.');
	return out;
}
