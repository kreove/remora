/**
 * The "all servers" view: one summary row per TrueNAS server, built from what each server's hub already holds (no extra calls to
 * TrueNAS). Used by the fleet page, the server switcher and the banners about the servers that are not the one on screen.
 */
import { capacityNotices } from './capacity.ts';
import { certificateNotice } from './certificate.ts';
import { levelAtLeast, levelTone } from './notify.ts';
import { serverLink, type ServerInfo } from './servers.ts';
import type { LiveSnapshot, LinkState } from './live.ts';

export interface FleetPool {
	name: string;
	status: string;
	healthy: boolean;
	/** 0 to 1, of the pool's raw space. */
	usedFraction: number | null;
	/** Bytes datasets can still use. */
	usableLeft: number | null;
}

/** Something on a server that deserves a look. `href` is where it can be seen (already with the server in it). */
export interface FleetNote {
	tone: 'warn' | 'bad';
	text: string;
	href: string;
	/** A stable key for closing a banner: kind and what it is about. */
	key: string;
}

export interface FleetServer extends ServerInfo {
	state: LinkState;
	/** Why it can't be reached, in a sentence. */
	problem: string | null;
	/** The TrueNAS host name and version, once connected. */
	hostname: string | null;
	version: string | null;
	pools: FleetPool[];
	alerts: { total: number; red: number };
	appUpdates: number;
	runningJobs: number;
	/** Whether changes can be made on this server (a write key and working sign-in). */
	canWrite: boolean;
	notes: FleetNote[];
}

export interface FleetResponse {
	servers: FleetServer[];
	readAt: number;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function toFleetServer(info: ServerInfo, snap: LiveSnapshot, now = Date.now()): FleetServer {
	const pools: FleetPool[] = snap.pools.map((p) => {
		const size = num(p.size);
		const allocated = num(p.allocated);
		return {
			name: String(p.name ?? ''),
			status: typeof p.status === 'string' ? p.status : 'UNKNOWN',
			healthy: p.healthy !== false,
			usedFraction: size && allocated !== null ? allocated / size : null,
			usableLeft: num(p.usable_left)
		};
	});
	const active = snap.alerts.filter((a) => !a.dismissed && levelAtLeast(a.level, 'WARNING'));
	const connection = snap.connection;
	const notes: FleetNote[] = [];
	const at = (path: string) => serverLink(info.id, path);
	if (connection.state !== 'ready' && connection.state !== 'fixtures') {
		notes.push({ tone: 'bad', text: connection.error?.message ?? `Not connected (${connection.state}).`, href: at('/'), key: 'link' });
	}
	for (const p of pools) {
		if (p.status !== 'ONLINE') notes.push({ tone: p.status === 'DEGRADED' ? 'warn' : 'bad', text: `Pool ${p.name} is ${p.status.toLowerCase()}.`, href: at('/zfs'), key: `health:${p.name}` });
	}
	for (const n of capacityNotices(snap.pools)) notes.push({ tone: n.tone, text: n.text, href: at(`/space#pool-${n.pool}`), key: `space:${n.pool}` });
	const cert = certificateNotice(connection.certificate, now);
	if (cert) notes.push({ tone: cert.tone, text: cert.text, href: at('/network'), key: 'cert' });
	const red = active.filter((a) => levelTone(a.level) === 'bad').length;
	if (red) notes.push({ tone: 'bad', text: `${red} TrueNAS alert${red === 1 ? '' : 's'} at error level or above.`, href: at('/alerts'), key: 'alerts' });
	return {
		...info,
		state: connection.state,
		problem: connection.error?.message ?? null,
		hostname: snap.system?.hostname ?? null,
		version: snap.system?.version ?? null,
		pools,
		alerts: { total: active.length, red },
		appUpdates: snap.apps.filter((a) => a.upgrade_available === true).length,
		runningJobs: snap.jobs.filter((j) => j.state === 'RUNNING' || j.state === 'WAITING').length,
		canWrite: connection.writes.enabled,
		notes
	};
}
