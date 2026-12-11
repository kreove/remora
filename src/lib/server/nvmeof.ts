/**
 * Turns TrueNAS's NVMe-oF answers into what the NVMe-oF page shows (`lib/nvmeof.ts`) and works out what stands out. Read defensively: a missing
 * field is a missing value, never a crash. Only the fields asked for in `queries.ts` arrive for hosts and host links, so no DH-HMAC-CHAP key can
 * come out (a test checks that).
 */
import { nqnOf, type NvmeHost, type NvmeNamespace, type NvmeNote, type NvmePort, type NvmeResponse, type NvmeService, type NvmeSession, type NvmeSubsystem, type NvmeTransport } from '../nvmeof.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const whole = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);

/** A link row's id of a side: `{host: {id}}`, a flattened `host.id` or a bare `host_id`, whichever TrueNAS used. */
function sideId(row: Obj, key: string): number | null {
	const nested = obj(row[key]);
	return whole(nested.id) ?? whole(row[`${key}.id`]) ?? whole(row[`${key}_id`]) ?? whole(row[key]);
}

export interface NvmeRaw {
	service: unknown;
	global: unknown;
	subsystems: unknown;
	namespaces: unknown;
	ports: unknown;
	hosts: unknown;
	portLinks: unknown;
	hostLinks: unknown;
	sessions: unknown;
	problems: string[];
	now: number;
}

export function toNvmeService(rows: unknown): NvmeService | null {
	const row = arr(rows).map(obj).find((r) => r.service === 'nvmet');
	return row ? { state: text(row.state) ?? 'UNKNOWN', enabled: row.enable === true } : null;
}

export function toNvme(raw: NvmeRaw): NvmeResponse {
	const cfg = obj(raw.global);
	const basenqn = text(cfg.basenqn);
	const service = raw.service && typeof raw.service === 'object' && 'state' in (raw.service as Obj) ? (raw.service as NvmeService) : toNvmeService(raw.service);

	const hostRows = arr(raw.hosts).map(obj).filter((h) => whole(h.id) !== null && text(h.hostnqn));
	const hostNqn = new Map(hostRows.map((h) => [whole(h.id)!, text(h.hostnqn)!]));
	const subsysRows = arr(raw.subsystems).map(obj).filter((s) => whole(s.id) !== null && text(s.name));
	const subsysName = new Map(subsysRows.map((s) => [whole(s.id)!, text(s.name)!]));
	const portRows = arr(raw.ports).map(obj).filter((p) => whole(p.id) !== null);

	const sessions: NvmeSession[] = arr(raw.sessions)
		.map(obj)
		.map((s) => {
			const sub = whole(s.subsys_id);
			return { subsystem: sub, subsystemName: (sub !== null ? subsysName.get(sub) : undefined) ?? (sub !== null ? `subsystem ${sub}` : ''), port: whole(s.port_id), hostnqn: text(s.hostnqn) ?? '', address: text(s.host_traddr) ?? '', controller: whole(s.ctrl) };
		})
		.filter((s) => s.subsystem !== null || s.hostnqn);

	const portLinks = arr(raw.portLinks).map(obj).map((l) => ({ id: whole(l.id), port: sideId(l, 'port'), subsys: sideId(l, 'subsys') })).filter((l): l is { id: number; port: number; subsys: number } => l.id !== null && l.port !== null && l.subsys !== null);
	const hostLinks = arr(raw.hostLinks).map(obj).map((l) => ({ id: whole(l.id), host: sideId(l, 'host'), subsys: sideId(l, 'subsys') })).filter((l): l is { id: number; host: number; subsys: number } => l.id !== null && l.host !== null && l.subsys !== null);

	const namespaceRows = arr(raw.namespaces).map(obj).filter((n) => whole(n.id) !== null);
	const namespaceOf = (n: Obj): number | null => whole(obj(n.subsys).id) ?? whole(n.subsys_id) ?? whole(n.subsys);

	const subsystems: NvmeSubsystem[] = subsysRows.map((s) => {
		const id = whole(s.id)!;
		const name = text(s.name)!;
		const namespaces: NvmeNamespace[] = namespaceRows
			.filter((n) => namespaceOf(n) === id)
			.map((n) => {
				const type = n.device_type === 'FILE' ? 'FILE' : 'ZVOL';
				return {
					id: whole(n.id)!,
					nsid: whole(n.nsid),
					type,
					path: text(n.device_path) ?? '',
					size: type === 'FILE' ? (typeof n.filesize === 'number' ? n.filesize : typeof n.filesize === 'string' && /^\d+$/.test(n.filesize) ? Number(n.filesize) : null) : null,
					enabled: n.enabled !== false,
					locked: n.locked === true
				} satisfies NvmeNamespace;
			})
			.sort((a, b) => (a.nsid ?? a.id) - (b.nsid ?? b.id));
		return {
			id,
			name,
			nqn: text(s.subnqn) ?? nqnOf(basenqn, name),
			allowAnyHost: s.allow_any_host === true,
			namespaces,
			ports: portLinks.filter((l) => l.subsys === id).map((l) => ({ port: l.port, link: l.id })),
			hosts: hostLinks.filter((l) => l.subsys === id && hostNqn.has(l.host)).map((l) => ({ host: l.host, nqn: hostNqn.get(l.host)!, link: l.id })),
			sessions: sessions.filter((x) => x.subsystem === id).length
		};
	});

	const ports: NvmePort[] = portRows.map((p) => {
		const id = whole(p.id)!;
		const trtype = text(p.addr_trtype);
		const transport: NvmeTransport = trtype === 'RDMA' || trtype === 'FC' ? trtype : 'TCP';
		const svc = p.addr_trsvcid;
		return {
			id,
			transport,
			address: text(p.addr_traddr) ?? '',
			service: typeof svc === 'number' ? String(svc) : text(svc),
			family: text(p.addr_adrfam) ?? '',
			enabled: p.enabled !== false,
			subsystems: portLinks.filter((l) => l.port === id).map((l) => l.subsys)
		};
	});

	const hosts: NvmeHost[] = hostRows.map((h) => {
		const id = whole(h.id)!;
		return { id, nqn: text(h.hostnqn)!, subsystems: hostLinks.filter((l) => l.host === id).map((l) => l.subsys) };
	});

	const base = { readAt: raw.now, service, basenqn, rdma: cfg.rdma === true, subsystems, ports, hosts, sessions, problems: raw.problems };
	return { ...base, notes: nvmeNotes(base) };
}

/** What deserves a look. Nothing is concluded from lists that could not be read: then the problems are what matters. */
export function nvmeNotes(r: Omit<NvmeResponse, 'notes'>): NvmeNote[] {
	const notes: NvmeNote[] = [];
	const configured = r.subsystems.length > 0;
	if (r.service) {
		const running = r.service.state === 'RUNNING';
		if (!running && configured && !r.problems.length) notes.push({ tone: 'bad', text: `The NVMe-oF service is ${r.service.state.toLowerCase()}: the ${r.subsystems.length} subsystem${r.subsystems.length === 1 ? '' : 's'} below cannot be reached until it is started.` });
		else if (!running && !configured) notes.push({ tone: 'info', text: 'The NVMe-oF service is off and nothing is set up yet.' });
		if (configured && !r.service.enabled && running) notes.push({ tone: 'warn', text: 'NVMe-oF is running but is not set to start at boot: after a restart of the server the subsystems stay unreachable until someone starts it.' });
		if (configured && !r.service.enabled && !running && !r.problems.length) notes.push({ tone: 'warn', text: 'NVMe-oF is also not set to start at boot.' });
	}
	if (r.problems.length) return notes;
	for (const s of r.subsystems) {
		if (!s.ports.length) notes.push({ tone: 'warn', text: `${s.name} is not offered on any port, so no host can connect to it.` });
		else if (!r.ports.some((p) => p.enabled && s.ports.some((l) => l.port === p.id))) notes.push({ tone: 'warn', text: `${s.name} is only offered on ports that are switched off.` });
		if (!s.namespaces.length) notes.push({ tone: 'warn', text: `${s.name} has no namespace: a host could connect and see no disk.` });
		if (s.allowAnyHost) notes.push({ tone: 'warn', text: `${s.name} is open: any host that can reach its port may connect, with no check and no password.` });
		else if (!s.hosts.length) notes.push({ tone: 'info', text: `${s.name} allows no host yet, so nobody can connect to it.` });
		for (const n of s.namespaces) {
			if (n.locked) notes.push({ tone: 'bad', text: `A namespace of ${s.name} (${n.path}) is on a locked dataset.` });
			else if (!n.enabled) notes.push({ tone: 'info', text: `Namespace ${n.nsid ?? n.id} of ${s.name} is switched off.` });
		}
	}
	for (const p of r.ports) {
		if (p.transport === 'RDMA' && !r.rdma) notes.push({ tone: 'bad', text: `Port ${p.id} uses RDMA, which is not switched on in the global settings.` });
		if (!p.enabled && p.subsystems.length) notes.push({ tone: 'warn', text: `Port ${p.id} (${p.address}) is switched off but ${p.subsystems.length} subsystem${p.subsystems.length === 1 ? ' is' : 's are'} offered on it.` });
		else if (!p.subsystems.length) notes.push({ tone: 'info', text: `Port ${p.id} (${p.address}) offers no subsystem.` });
	}
	return notes;
}
