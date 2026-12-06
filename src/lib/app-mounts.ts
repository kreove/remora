/**
 * What an app's containers mount, read from `app.query`'s `active_workloads` (never from the app's
 * `config`, which holds passwords). Shared by the Apps page and the dataset editor.
 *
 * Why it matters: a container that bind-mounts a pool (say `/mnt/minivault`) keeps its own copy of every
 * dataset that was mounted when it started. A dataset unmounted or deleted afterwards can stay "busy" until
 * that app is restarted.
 */

export interface AppMount {
	/** The path on the host, or a Docker volume's directory. */
	source: string;
	/** The path inside the container. */
	destination: string;
	/** `rw`/`ro` when TrueNAS says so, else empty. */
	mode: string;
	/** `bind` (a host path), `volume` (a Docker volume) or what Docker reports. */
	type: string;
	/** The services (containers) of the app that have this mount. */
	services: string[];
}

interface RawMount {
	source?: unknown;
	destination?: unknown;
	mode?: unknown;
	type?: unknown;
}
interface RawContainer {
	service_name?: unknown;
	volume_mounts?: unknown;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Every distinct mount of an app, with the services that have it, bind mounts first. */
export function appMounts(app: { active_workloads?: unknown }): AppMount[] {
	const workloads = (app.active_workloads ?? {}) as { container_details?: unknown };
	const containers = Array.isArray(workloads.container_details) ? (workloads.container_details as RawContainer[]) : [];
	const byKey = new Map<string, AppMount>();
	for (const c of containers) {
		const service = str(c?.service_name);
		const mounts = Array.isArray(c?.volume_mounts) ? (c.volume_mounts as RawMount[]) : [];
		for (const m of mounts) {
			const source = str(m?.source);
			const destination = str(m?.destination);
			if (!source) continue;
			const key = `${source}\n${destination}`;
			const have = byKey.get(key);
			if (have) {
				if (service && !have.services.includes(service)) have.services.push(service);
			} else {
				byKey.set(key, { source, destination, mode: str(m?.mode), type: str(m?.type), services: service ? [service] : [] });
			}
		}
	}
	return [...byKey.values()].sort((a, b) => Number(b.type === 'bind') - Number(a.type === 'bind') || a.source.localeCompare(b.source));
}

/** TrueNAS keeps its own bookkeeping under /mnt/.ix-apps; those mounts are not the user's data. */
export const isInternalMount = (m: AppMount) => m.type !== 'bind' || m.source.startsWith('/mnt/.ix-apps/') || m.source === '/mnt/.ix-apps';

/** The host paths under /mnt an app mounts: the ones that can hold a dataset. */
export function dataMounts(app: { active_workloads?: unknown }): AppMount[] {
	return appMounts(app).filter((m) => !isInternalMount(m) && (m.source === '/mnt' || m.source.startsWith('/mnt/')));
}

export interface AppHold {
	app: string;
	/** The mounted host path. */
	source: string;
	/**
	 * `covers`: the mount is this dataset's folder or one above it (the app sees this dataset's files and,
	 * once started, keeps its own copy of the dataset's mount). `inside`: the mount is a folder in the dataset.
	 */
	relation: 'covers' | 'inside';
	/** Whether the app is running (a stopped app holds nothing). */
	running: boolean;
}

const trimSlash = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);

/** The apps whose mounts include a dataset's folder (`mountpoint`, e.g. /mnt/minivault/vergeos). */
export function appsHolding(apps: Array<{ name?: unknown; state?: unknown; active_workloads?: unknown }>, mountpoint: string | null): AppHold[] {
	if (!mountpoint) return [];
	const mp = trimSlash(mountpoint);
	const holds: AppHold[] = [];
	for (const app of apps) {
		// One line per app: a mount that covers the dataset wins over one inside it.
		let best: AppHold | null = null;
		for (const m of dataMounts(app)) {
			const source = trimSlash(m.source);
			const relation = source === mp || mp.startsWith(`${source}/`) ? 'covers' : source.startsWith(`${mp}/`) ? 'inside' : null;
			if (!relation || (best && best.relation === 'covers')) continue;
			best = { app: String(app.name), source: m.source, relation, running: app.state === 'RUNNING' || app.state === 'DEPLOYING' };
		}
		if (best) holds.push(best);
	}
	return holds.sort((a, b) => a.app.localeCompare(b.app));
}
