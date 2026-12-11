/**
 * What the NVMe over fabrics page shows, and the rules for names and values that the forms and the server share. Pure: no I/O.
 *
 * NVMe-oF on TrueNAS is a few objects that point at each other: a *subsystem* (what a host connects to, named by an NQN) holds one or more
 * *namespaces* (the zvol or file that holds the data, the NVMe word for a LUN), is offered on one or more *ports* (an address and a TCP port) and
 * is open either to any host or to the *hosts* (each named by its own NQN) that are allowed on it. Remora reads all of it and, for admins, edits it.
 *
 * Not handled, on purpose: DH-HMAC-CHAP keys (Remora would have to read or hold secrets; TrueNAS keeps them), RDMA and Fibre Channel ports, ANA,
 * and the global settings (base NQN, RDMA, ANA, kernel backend).
 */

export type NvmeDeviceType = 'ZVOL' | 'FILE';
export type NvmeTransport = 'TCP' | 'RDMA' | 'FC';

export interface NvmeNamespace {
	id: number;
	/** The number a host sees it as, inside its subsystem. */
	nsid: number | null;
	type: NvmeDeviceType;
	/** `zvol/pool/name` or the file's path. */
	path: string;
	/** The file's size in bytes (file namespaces only). */
	size: number | null;
	enabled: boolean;
	locked: boolean;
}

export interface NvmeSubsystem {
	id: number;
	name: string;
	/** What a host connects to. */
	nqn: string;
	/** True: any host that can reach a port may connect, with no check. */
	allowAnyHost: boolean;
	namespaces: NvmeNamespace[];
	/** The ports it is offered on; `link` is what is deleted to take it off. */
	ports: Array<{ port: number; link: number }>;
	/** The hosts allowed on it; `link` is what is deleted to take the permission away. */
	hosts: Array<{ host: number; nqn: string; link: number }>;
	/** Controllers connected to it right now. */
	sessions: number;
}

export interface NvmePort {
	id: number;
	transport: NvmeTransport;
	address: string;
	/** The TCP port number (as TrueNAS reports it). */
	service: string | null;
	family: string;
	enabled: boolean;
	/** The ids of the subsystems offered on it. */
	subsystems: number[];
}

export interface NvmeHost {
	id: number;
	nqn: string;
	/** The ids of the subsystems it is allowed on. */
	subsystems: number[];
}

export interface NvmeSession {
	subsystem: number | null;
	subsystemName: string;
	port: number | null;
	hostnqn: string;
	address: string;
	controller: number | null;
}

export interface NvmeNote {
	tone: 'bad' | 'warn' | 'info';
	text: string;
}

export interface NvmeService {
	state: string;
	enabled: boolean;
}

export interface NvmeResponse {
	readAt: number;
	/** Null when TrueNAS could not be asked (see `problems`) or lists no such service. */
	service: NvmeService | null;
	basenqn: string | null;
	rdma: boolean;
	subsystems: NvmeSubsystem[];
	ports: NvmePort[];
	hosts: NvmeHost[];
	sessions: NvmeSession[];
	notes: NvmeNote[];
	/** Parts TrueNAS could not answer: nothing in the lists above can be taken as complete while this is not empty. */
	problems: string[];
}

/** What the forms need and the server re-reads before every change: the zvols that can hold a namespace and the addresses a port may use. */
export interface NvmeChoices {
	/** `zvol/pool/name` -> what TrueNAS calls it. */
	zvols: Record<string, string>;
	addresses: string[];
}

// --- names and values ---------------------------------------------------------------------------------------------------------

export const MAX_SUBSYS_NAME = 64;
export const DEFAULT_NVME_PORT = 4420;
export const MIN_NS_FILESIZE = 2 ** 20;
export const MAX_NS_FILESIZE = 64 * 2 ** 40;

/** The name part of a subsystem (TrueNAS puts the base NQN in front of it). */
export function subsysNameProblem(name: string): string | null {
	if (!name) return 'Give the subsystem a name.';
	if (name.length > MAX_SUBSYS_NAME) return `At most ${MAX_SUBSYS_NAME} characters.`;
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return 'Use letters, digits, dots, dashes and underscores, starting with a letter or digit.';
	return null;
}

/** A host NQN: `nqn.<year>-<month>.<reversed domain>[:<anything printable>]`, at most 223 bytes (NVMe's own limit). */
export function hostNqnProblem(nqn: string): string | null {
	if (!nqn) return 'Give the host\'s NQN.';
	if (nqn.length > 223) return 'An NQN is at most 223 characters.';
	if (!/^nqn\.\d{4}-(0[1-9]|1[0-2])\.[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[\x21-\x7e]+)?$/.test(nqn)) return 'An NQN looks like nqn.2014-08.org.nvmexpress:uuid:… (nqn, a year-month, a reversed domain, then an optional colon and name; no spaces).';
	return null;
}

export function portNumberProblem(port: number): string | null {
	return Number.isInteger(port) && port >= 1 && port <= 65535 ? null : 'A port number is 1 to 65535.';
}

/** A file namespace is a new file inside a dataset: the same rule as an iSCSI file extent, so an existing file is never adopted. */
export function nsFilesizeProblem(size: number): string | null {
	if (!Number.isSafeInteger(size) || size < MIN_NS_FILESIZE || size > MAX_NS_FILESIZE) return 'The file size must be between 1 MiB and 64 TiB.';
	if (size % 4096 !== 0) return 'The file size must be a multiple of 4096 bytes.';
	return null;
}

/** The NQN a host connects to for a subsystem; TrueNAS builds it from the base NQN and the name unless one was given. */
export const nqnOf = (basenqn: string | null, name: string): string => (basenqn ? `${basenqn}:${name}` : name);
