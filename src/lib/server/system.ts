/**
 * Turns the service list, update status and a few counts into what the System page shows (`lib/system.ts`).
 * Read defensively: a field TrueNAS leaves out or nulls must not hide the rest.
 */
import { SHARE_SERVICE, serviceLabel, serviceNote, type NfsClient, type ServiceRow, type SmbClient, type SystemResponse, type UpdateInfo } from '../system.ts';
import { toEpochMs } from '../format.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

export function toServices(rows: unknown, enabledShares: { cifs: number; nfs: number }): ServiceRow[] {
	const out: ServiceRow[] = [];
	for (const raw of arr(rows)) {
		const r = obj(raw);
		const name = text(r.service);
		if (!name) continue;
		const state = text(r.state) ?? 'UNKNOWN';
		const base = {
			name,
			label: serviceLabel(name),
			state,
			running: state === 'RUNNING',
			atBoot: r.enable === true,
			sharesUsing: name === SHARE_SERVICE.smb ? enabledShares.cifs : name === SHARE_SERVICE.nfs ? enabledShares.nfs : 0
		};
		out.push({ ...base, ...serviceNote(base) });
	}
	// What is on first, then by name
	return out.sort((a, b) => Number(b.running) - Number(a.running) || Number(b.atBoot) - Number(a.atBoot) || a.label.localeCompare(b.label));
}

/** `new_version` has no fixed shape in the docs: take a version string from wherever it sits, else say there is one. */
function versionOf(v: unknown): string | null {
	if (v === null || v === undefined) return null;
	if (typeof v === 'string') return v || null;
	const o = obj(v);
	const manifest = obj(o.manifest);
	return text(o.version) ?? text(manifest.version) ?? text(o.name) ?? 'a newer version';
}

export function toUpdate(status: unknown, config: unknown): UpdateInfo | null {
	const s = obj(status);
	if (!Object.keys(s).length) return null;
	const inner = obj(s.status);
	const current = obj(inner.current_version);
	const c = obj(config);
	return {
		code: text(s.code) ?? 'UNKNOWN',
		train: text(current.train),
		profile: text(current.profile) ?? text(c.profile),
		newVersion: versionOf(inner.new_version),
		checksAutomatically: typeof c.autocheck === 'boolean' ? c.autocheck : null,
		error: text(s.error)
	};
}

const whole = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : null);

/** "10.2.110.193:962" → "10.2.110.193"; "[fe80::1]:962" → "fe80::1". */
function hostOf(address: string | null): string | null {
	if (!address) return null;
	const v6 = /^\[(.+)\]:\d+$/.exec(address);
	if (v6) return v6[1]!;
	return /^[^:]+:\d+$/.test(address) ? address.replace(/:\d+$/, '') : address;
}

/**
 * NFS clients from `nfs.get_nfs4_clients` and `nfs.get_nfs3_clients`. Keeps who they are and how busy they are; the open file names
 * and lock owners TrueNAS also lists are not passed on. Busiest (most open files) first, then by name.
 */
export function toNfsClients(v4: unknown, v3: unknown): NfsClient[] {
	const out: NfsClient[] = [];
	for (const raw of Array.isArray(v4) ? v4 : []) {
		if (!raw || typeof raw !== 'object') continue;
		const c = raw as { id?: unknown; info?: Record<string, unknown>; states?: unknown };
		const info = c.info ?? {};
		const minor = whole(info['minor version']);
		let opens = 0;
		let writing = 0;
		let locks = 0;
		let delegations = 0;
		for (const group of Array.isArray(c.states) ? c.states : []) {
			if (!group || typeof group !== 'object') continue;
			for (const s of Object.values(group as Record<string, unknown>)) {
				if (!s || typeof s !== 'object') continue;
				const { type, access } = s as { type?: unknown; access?: unknown };
				const kind = typeof type === 'string' ? type.toLowerCase() : '';
				if (kind === 'open') {
					opens++;
					if (typeof access === 'string' && access.includes('w')) writing++;
				} else if (kind === 'lock') locks++;
				else if (kind.startsWith('deleg')) delegations++;
			}
		}
		out.push({
			id: String(c.id ?? ''),
			name: text(info.name)?.replace(/^Linux NFSv4(\.\d+)?\s+/, '') ?? null,
			address: hostOf(text(info.address)),
			version: minor === null ? 'NFSv4' : `NFSv4.${minor}`,
			status: text(info.status),
			idleSeconds: whole(info['seconds from last renew']),
			callback: text(info['callback state']),
			export: null,
			opens,
			writing,
			locks,
			delegations
		});
	}
	for (const raw of Array.isArray(v3) ? v3 : []) {
		if (!raw || typeof raw !== 'object') continue;
		const c = raw as { ip?: unknown; export?: unknown };
		const address = text(c.ip);
		out.push({ id: `v3:${address ?? ''}:${text(c.export) ?? ''}`, name: null, address, version: 'NFSv3', status: null, idleSeconds: null, callback: null, export: text(c.export), opens: 0, writing: 0, locks: 0, delegations: 0 });
	}
	return out.sort((a, b) => b.opens - a.opens || (a.name ?? a.address ?? '').localeCompare(b.name ?? b.address ?? ''));
}

/** Samba writes "ipv4:10.0.0.5:51000" or "ipv6:fd00::5:51000": the last part is always the port. */
function peerAddress(value: string | null): string | null {
	if (!value) return null;
	const m = /^ipv[46]:(.+):\d+$/.exec(value);
	return m ? m[1]!.replace(/^\[(.*)\]$/, '$1') : hostOf(value);
}

/** "SMB3_11" is SMB 3.1.1. */
function dialect(value: string | null): string | null {
	const m = value === null ? null : /^SMB(\d)_(\d)(\d)$/.exec(value);
	return m ? `SMB ${m[1]}.${m[2]}${m[3] === '0' ? '' : `.${m[3]}`}` : value;
}

const degree = (crypto: unknown): 'full' | 'partial' | 'none' => {
	const d = (crypto as { degree?: unknown } | null | undefined)?.degree;
	return d === 'full' || d === 'partial' ? d : 'none';
};

/**
 * SMB sessions from `smb.status` SESSIONS joined with its SHARES (Samba's own field names). Accounts are passed on only when `users` is
 * true. `IPC$`, the hidden channel every client opens, is not a share. Oldest first.
 */
export function toSmbClients(sessions: unknown, connections: unknown, users: boolean): SmbClient[] {
	const shares = new Map<string, Set<string>>();
	const encrypted = new Set<string>();
	for (const raw of Array.isArray(connections) ? connections : []) {
		if (!raw || typeof raw !== 'object') continue;
		const c = raw as { session_id?: unknown; service?: unknown; encryption?: unknown };
		const id = String(c.session_id ?? '');
		const name = text(c.service);
		if (degree(c.encryption) !== 'none') encrypted.add(id);
		if (!name || name.toUpperCase() === 'IPC$') continue;
		if (!shares.has(id)) shares.set(id, new Set());
		shares.get(id)!.add(name);
	}
	const out: SmbClient[] = [];
	for (const raw of Array.isArray(sessions) ? sessions : []) {
		if (!raw || typeof raw !== 'object') continue;
		const s = raw as Record<string, unknown>;
		const id = String(s.session_id ?? '');
		const session = degree(s.encryption);
		out.push({
			id,
			user: users ? text(s.username) : null,
			computer: text(s.remote_machine),
			address: peerAddress(text(s.hostname)),
			protocol: dialect(text(s.session_dialect)),
			encryption: session === 'none' && encrypted.has(id) ? 'partial' : session,
			shares: [...(shares.get(id) ?? [])].sort((a, b) => a.localeCompare(b)),
			since: toEpochMs(s.creation_time)
		});
	}
	return out.sort((a, b) => (a.since ?? 0) - (b.since ?? 0) || (a.computer ?? '').localeCompare(b.computer ?? ''));
}

export interface SystemFacts {
	version: string | null;
	services: unknown;
	update: unknown;
	updateConfig: unknown;
	nfsClients: unknown;
	nfsClients4?: unknown;
	nfsClients3?: unknown;
	enabledShares: { cifs: number; nfs: number };
	problems: string[];
}

export function toSystem(facts: SystemFacts, now = Date.now()): SystemResponse {
	const services = toServices(facts.services, facts.enabledShares);
	const update = toUpdate(facts.update, facts.updateConfig);
	const nfsClientList = toNfsClients(facts.nfsClients4, facts.nfsClients3);
	const listed = Array.isArray(facts.nfsClients4) || Array.isArray(facts.nfsClients3);
	const clients = listed ? nfsClientList.length : typeof facts.nfsClients === 'number' && Number.isFinite(facts.nfsClients) ? facts.nfsClients : null;
	const notes: SystemResponse['notes'] = [];
	for (const s of services) if (s.note && s.tone !== 'ok' && s.tone !== '') notes.push({ tone: s.tone === 'bad' ? 'bad' : 'warn', text: `${s.label}: ${s.note}` });
	if (update?.newVersion) notes.push({ tone: 'info', text: `TrueNAS has an update: ${update.newVersion}. It can be installed from the Updates section below or in TrueNAS.` });
	if (update?.code === 'REBOOT_REQUIRED') notes.push({ tone: 'warn', text: 'TrueNAS has installed an update and needs a restart to use it. Restart in TrueNAS when it suits: NFS and SMB stop for a few minutes.' });
	if (update?.error) notes.push({ tone: 'warn', text: `TrueNAS could not check for updates: ${update.error}` });
	if (update && update.checksAutomatically === false) notes.push({ tone: 'info', text: 'TrueNAS is not set to check for updates by itself.' });
	return { version: facts.version, services, update, nfsClients: clients, nfsClientList, notes, problems: facts.problems, readAt: now };
}
