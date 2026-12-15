/**
 * The System page: which services run (SMB, NFS, SSH, …), whether they start at boot, and whether TrueNAS has an update.
 * Read-only. Pure types and helpers shared by the server (`server/system.ts`) and the browser.
 */

export type ServiceTone = 'ok' | 'warn' | 'bad' | '';

export interface ServiceRow {
	/** TrueNAS's name for it (`cifs`, `nfs`, …). */
	name: string;
	/** What people call it. */
	label: string;
	running: boolean;
	/** The state TrueNAS reports (RUNNING, STOPPED, …). */
	state: string;
	/** Starts when the server boots. */
	atBoot: boolean;
	/** Shares that need this service and are switched on. */
	sharesUsing: number;
	note: string | null;
	tone: ServiceTone;
}

export interface UpdateInfo {
	/** TrueNAS's own verdict: NORMAL, ERROR, REBOOT_REQUIRED, HA_UNAVAILABLE. */
	code: string;
	/** Where updates come from: the train (e.g. TrueNAS-SCALE-Goldeye) and profile (GENERAL, CONFORMING, …). */
	train: string | null;
	profile: string | null;
	/** The newer version TrueNAS offers, or null when this one is current. */
	newVersion: string | null;
	checksAutomatically: boolean | null;
	/** Why TrueNAS could not check, when it says. */
	error: string | null;
}

/** One NFS client as TrueNAS lists it. Names, addresses and counts only: no file names, no owner ids. */
export interface NfsClient {
	id: string;
	/** What the client calls itself (its host name), without the "Linux NFSv4.1" prefix. Null when it gives none (NFSv3). */
	name: string | null;
	/** IP address, without the port. */
	address: string | null;
	/** "NFSv3", "NFSv4.0", "NFSv4.1", … */
	version: string;
	/** NFSv4: confirmed, unconfirmed, courtesy, expired. Null for NFSv3. */
	status: string | null;
	/** NFSv4: seconds since the client last checked in. */
	idleSeconds: number | null;
	/** NFSv4: is the server able to call the client back (UP/DOWN). */
	callback: string | null;
	/** NFSv3: the export it uses. */
	export: string | null;
	/** NFSv4 state it holds: open files, of those open for writing, locks, delegations. */
	opens: number;
	writing: number;
	locks: number;
	delegations: number;
}

/** One SMB session: who, from where and to which shares. No file names. */
export interface SmbClient {
	id: string;
	/** The account signed in. Null when the viewer may not see accounts (not an admin), or TrueNAS names none. */
	user: string | null;
	/** What the client calls itself; often just its address. */
	computer: string | null;
	address: string | null;
	/** "SMB 3.1.1", … */
	protocol: string | null;
	encryption: 'full' | 'partial' | 'none';
	/** Names of the shares it is connected to. */
	shares: string[];
	/** When it signed in, in ms. */
	since: number | null;
}

export interface SmbClients {
	/** Null when TrueNAS could not list them (see `problem`). */
	clients: SmbClient[] | null;
	problem: string | null;
	/** False for non-admins: accounts are left out. */
	showsUsers: boolean;
}

export interface SystemResponse {
	version: string | null;
	services: ServiceRow[];
	update: UpdateInfo | null;
	/** NFS clients connected right now. */
	nfsClients: number | null;
	/** Who they are, busiest first. Empty when TrueNAS could not list them (see `problems`). */
	nfsClientList: NfsClient[];
	notes: Array<{ tone: 'bad' | 'warn' | 'info'; text: string }>;
	/** Parts that could not be read (the rest is still shown). */
	problems: string[];
	readAt: number;
}

/** TrueNAS service names to words. Anything not listed shows under its own name. */
export const SERVICE_LABELS: Record<string, string> = {
	cifs: 'SMB (Windows file sharing)',
	nfs: 'NFS',
	ssh: 'SSH',
	ftp: 'FTP',
	iscsitarget: 'iSCSI',
	nvmet: 'NVMe over fabrics',
	s3: 'S3 object storage',
	snmp: 'SNMP',
	ups: 'UPS monitoring',
	smartd: 'SMART monitoring',
	lldp: 'LLDP',
	openvpn_server: 'OpenVPN server',
	openvpn_client: 'OpenVPN client',
	webdav: 'WebDAV',
	glusterd: 'Gluster'
};

export function serviceLabel(name: string): string {
	return SERVICE_LABELS[name] ?? name;
}

/** Which service a kind of share needs. */
export const SHARE_SERVICE = { smb: 'cifs', nfs: 'nfs' } as const;

/**
 * What stands out about one service. A service people use should be running and should come back after a reboot:
 * - switched on for boot but not running (it died, or stopped on purpose);
 * - running but not starting at boot (it is gone after the next restart);
 * - stopped while enabled shares need it (the shares don't work).
 */
export function serviceNote(row: Pick<ServiceRow, 'running' | 'atBoot' | 'sharesUsing' | 'label'>): { tone: ServiceTone; note: string | null } {
	if (!row.running && row.sharesUsing > 0) {
		return { tone: 'bad', note: `Stopped, but ${row.sharesUsing} enabled share${row.sharesUsing === 1 ? ' needs' : 's need'} it, so ${row.sharesUsing === 1 ? 'it does' : 'they do'} not work.` };
	}
	if (!row.running && row.atBoot) return { tone: 'warn', note: 'Set to start at boot, but not running now.' };
	if (row.running && !row.atBoot) return { tone: 'warn', note: 'Running, but not set to start at boot: it will be gone after the next restart.' };
	return { tone: row.running ? 'ok' : '', note: null };
}
