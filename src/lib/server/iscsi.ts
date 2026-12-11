/**
 * Turns TrueNAS's iSCSI answers into what the iSCSI page shows (`lib/iscsi.ts`) and works out what stands out. Read defensively: a
 * missing field is a missing value, never a crash. Only the fields asked for in `queries.ts` arrive, and none is a secret (the CHAP
 * secrets are never selected; a test checks that nothing of the kind can come out).
 */
import { iqnOf, type AuthMethod, type DiscoveryAuth, type IscsiAuth, type IscsiExtent, type IscsiGroup, type IscsiInitiatorGroup, type IscsiLun, type IscsiNote, type IscsiPortal, type IscsiResponse, type IscsiService, type IscsiSession, type IscsiTarget } from '../iscsi.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const whole = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);
const METHODS: readonly string[] = ['NONE', 'CHAP', 'CHAP_MUTUAL'];
const method = (v: unknown): AuthMethod => (typeof v === 'string' && METHODS.includes(v) ? (v as AuthMethod) : 'NONE');

export interface IscsiRaw {
	service: unknown;
	global: unknown;
	targets: unknown;
	extents: unknown;
	portals: unknown;
	initiators: unknown;
	auth: unknown;
	links: unknown;
	sessions: unknown;
	problems: string[];
	now: number;
}

export function toIscsiService(rows: unknown): IscsiService | null {
	const row = arr(rows).map(obj).find((r) => r.service === 'iscsitarget');
	return row ? { state: text(row.state) ?? 'UNKNOWN', enabled: row.enable === true } : null;
}

export function toIscsi(raw: IscsiRaw): IscsiResponse {
	const cfg = obj(raw.global);
	const basename = text(cfg.basename);
	const port = whole(cfg.listen_port);
	const service = raw.service && typeof raw.service === 'object' && 'state' in (raw.service as Obj) ? (raw.service as IscsiService) : toIscsiService(raw.service);

	const extentRows = arr(raw.extents).map(obj).filter((e) => whole(e.id) !== null);
	const extentName = new Map(extentRows.map((e) => [whole(e.id)!, text(e.name) ?? `extent ${whole(e.id)}`]));

	const targetRows = arr(raw.targets).map(obj).filter((t) => whole(t.id) !== null && text(t.name));
	const targetName = new Map(targetRows.map((t) => [whole(t.id)!, text(t.name)!]));

	const linkRows = arr(raw.links).map(obj).filter((l) => whole(l.id) !== null && whole(l.target) !== null && whole(l.extent) !== null);

	const sessions: IscsiSession[] = arr(raw.sessions)
		.map(obj)
		.map((s) => {
			const target = text(s.target) ?? '';
			const hit = targetRows.find((t) => iqnOf(basename, text(t.name)!) === target);
			return { target, targetId: hit ? whole(hit.id) : null, initiator: text(s.initiator) ?? '', address: text(s.initiator_addr) ?? '', alias: text(s.initiator_alias) };
		})
		.filter((s) => s.target || s.initiator);

	const targets: IscsiTarget[] = targetRows.map((t) => {
		const id = whole(t.id)!;
		const name = text(t.name)!;
		const groups: IscsiGroup[] = arr(t.groups)
			.map(obj)
			.filter((g) => whole(g.portal) !== null)
			.map((g) => ({ portal: whole(g.portal)!, initiator: whole(g.initiator), authmethod: method(g.authmethod), auth: whole(g.auth) }));
		const luns: IscsiLun[] = linkRows
			.filter((l) => whole(l.target) === id)
			.map((l) => ({ id: whole(l.id)!, lunid: whole(l.lunid) ?? 0, extent: whole(l.extent)!, extentName: extentName.get(whole(l.extent)!) ?? `extent ${whole(l.extent)}` }))
			.sort((a, b) => a.lunid - b.lunid);
		return { id, name, iqn: iqnOf(basename, name), alias: text(t.alias), groups, luns, sessions: sessions.filter((s) => s.targetId === id).length };
	});

	const extents: IscsiExtent[] = extentRows.map((e) => {
		const id = whole(e.id)!;
		const type = e.type === 'FILE' ? 'FILE' : 'DISK';
		const disk = text(e.disk);
		return {
			id,
			name: extentName.get(id)!,
			type,
			backing: (type === 'FILE' ? text(e.path) : disk) ?? text(e.path) ?? disk ?? '',
			size: type === 'FILE' ? (typeof e.filesize === 'number' ? e.filesize : typeof e.filesize === 'string' && /^\d+$/.test(e.filesize) ? Number(e.filesize) : null) : null,
			blocksize: whole(e.blocksize),
			ro: e.ro === true,
			enabled: e.enabled !== false,
			comment: text(e.comment) ?? '',
			naa: text(e.naa),
			locked: e.locked === true,
			usedBy: linkRows
				.filter((l) => whole(l.extent) === id)
				.map((l) => ({ target: whole(l.target)!, name: targetName.get(whole(l.target)!) ?? `target ${whole(l.target)}`, lunid: whole(l.lunid) ?? 0, link: whole(l.id)! }))
		};
	});

	const portals: IscsiPortal[] = arr(raw.portals)
		.map(obj)
		.filter((p) => whole(p.id) !== null)
		.map((p) => {
			const id = whole(p.id)!;
			return {
				id,
				comment: text(p.comment) ?? '',
				tag: whole(p.tag),
				listen: arr(p.listen)
					.map(obj)
					.filter((l) => text(l.ip))
					.map((l) => ({ ip: text(l.ip)!, port: whole(l.port) ?? port ?? 3260 })),
				usedBy: targets.filter((t) => t.groups.some((g) => g.portal === id)).map((t) => t.id)
			};
		});

	const initiators: IscsiInitiatorGroup[] = arr(raw.initiators)
		.map(obj)
		.filter((i) => whole(i.id) !== null)
		.map((i) => {
			const id = whole(i.id)!;
			return { id, comment: text(i.comment) ?? '', initiators: arr(i.initiators).filter((x): x is string => typeof x === 'string' && x !== ''), usedBy: targets.filter((t) => t.groups.some((g) => g.initiator === id)).map((t) => t.id) };
		});

	const auth: IscsiAuth[] = arr(raw.auth)
		.map(obj)
		.filter((a) => whole(a.id) !== null && whole(a.tag) !== null)
		.map((a) => {
			const tag = whole(a.tag)!;
			return {
				id: whole(a.id)!,
				tag,
				user: text(a.user) ?? '',
				peeruser: text(a.peeruser) ?? '',
				discovery: method(a.discovery_auth) as DiscoveryAuth,
				usedBy: targets.filter((t) => t.groups.some((g) => g.auth === tag)).map((t) => t.id)
			};
		});

	const base = { readAt: raw.now, service, basename, port, targets, extents, portals, initiators, auth, sessions, problems: raw.problems };
	return { ...base, notes: iscsiNotes(base) };
}

/** What deserves a look. Nothing is concluded from lists that could not be read: then the problems are what matters. */
export function iscsiNotes(r: Omit<IscsiResponse, 'notes'>): IscsiNote[] {
	const notes: IscsiNote[] = [];
	const configured = r.targets.length > 0;
	if (r.service) {
		const running = r.service.state === 'RUNNING';
		if (!running && configured && !r.problems.length) notes.push({ tone: 'bad', text: `The iSCSI service is ${r.service.state.toLowerCase()}: the ${r.targets.length} target${r.targets.length === 1 ? '' : 's'} below cannot be reached until it is started.` });
		else if (!running && !configured) notes.push({ tone: 'info', text: 'The iSCSI service is off and nothing is set up yet.' });
		if (configured && !r.service.enabled && running) notes.push({ tone: 'warn', text: 'iSCSI is running but is not set to start at boot: after a restart of the server the targets stay unreachable until someone starts it.' });
		if (configured && !r.service.enabled && !running && !r.problems.length) notes.push({ tone: 'warn', text: 'iSCSI is also not set to start at boot.' });
	}
	if (r.problems.length) return notes;
	for (const t of r.targets) {
		if (!t.groups.length) notes.push({ tone: 'bad', text: `${t.name} has no portal group, so no client can log in to it.` });
		if (!t.luns.length) notes.push({ tone: 'warn', text: `${t.name} has no LUN: a client could log in and see no disk.` });
		for (const g of t.groups) {
			if (g.authmethod === 'NONE' && g.initiator === null) {
				notes.push({ tone: 'warn', text: `${t.name} is open: any initiator that can reach portal ${g.portal} may log in, with no password.` });
				break;
			}
		}
		for (const g of t.groups) {
			if (g.authmethod !== 'NONE' && !r.auth.some((a) => a.tag === g.auth)) {
				notes.push({ tone: 'bad', text: `${t.name} asks for ${g.authmethod === 'CHAP' ? 'CHAP' : 'mutual CHAP'} but no credential has the tag ${g.auth ?? '(none)'}, so nobody can log in.` });
				break;
			}
		}
	}
	for (const e of r.extents) {
		if (e.locked) notes.push({ tone: 'bad', text: `Extent ${e.name} is on a locked dataset.` });
		else if (e.usedBy.length && !e.enabled) notes.push({ tone: 'warn', text: `Extent ${e.name} is switched off but ${e.usedBy.map((u) => u.name).join(', ')} still lists it.` });
		else if (!e.usedBy.length) notes.push({ tone: 'info', text: `Extent ${e.name} is not used by any target.` });
	}
	for (const p of r.portals) if (!p.usedBy.length) notes.push({ tone: 'info', text: `Portal ${p.id}${p.comment ? ` (${p.comment})` : ''} is not used by any target.` });
	return notes;
}
