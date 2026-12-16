/**
 * Turns TrueNAS's Docker, catalog, image and registry answers into what the Apps settings page shows (`lib/apps-settings.ts`). Read defensively. Only
 * the fields asked for in `queries.ts` arrive; a registry's password is never among them.
 */
import type { AddressPool, AppRegistry, AppsSettingsResponse, CatalogSettings, DockerImage, DockerSettings, RegistryMirror } from '../apps-settings.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const whole = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);

export function toDockerSettings(raw: unknown): DockerSettings | null {
	const r = obj(raw);
	if (Object.keys(r).length === 0) return null;
	const addressPools: AddressPool[] = arr(r.address_pools).flatMap((p) => {
		const o = obj(p);
		const base = text(o.base);
		const size = whole(o.size);
		return base && size !== null ? [{ base, size }] : [];
	});
	const registryMirrors: RegistryMirror[] = arr(r.registry_mirrors).flatMap((m) => {
		const o = obj(m);
		const url = text(o.url);
		return url ? [{ url, insecure: o.insecure === true }] : [];
	});
	return {
		pool: text(r.pool),
		dataset: text(r.dataset),
		enableImageUpdates: r.enable_image_updates === true,
		addressPools,
		cidrV6: text(r.cidr_v6) ?? '',
		registryMirrors
	};
}

export function toImages(rows: unknown): DockerImage[] {
	const out: DockerImage[] = [];
	for (const raw of arr(rows)) {
		const r = obj(raw);
		const id = text(r.id);
		if (!id) continue;
		const created = text(r.created);
		const ms = created ? Date.parse(created) : NaN;
		out.push({
			id,
			tags: arr(r.repo_tags).filter((t): t is string => typeof t === 'string'),
			size: whole(r.size),
			created: Number.isFinite(ms) ? ms : null,
			dangling: r.dangling === true,
			updateAvailable: r.update_available === true
		});
	}
	return out.sort((a, b) => Number(a.tags.length === 0) - Number(b.tags.length === 0) || (a.tags[0] ?? '').localeCompare(b.tags[0] ?? '') || a.id.localeCompare(b.id));
}

export function toRegistries(rows: unknown): AppRegistry[] {
	const out: AppRegistry[] = [];
	for (const raw of arr(rows)) {
		const r = obj(raw);
		const id = whole(r.id);
		const name = text(r.name);
		if (id === null || !name) continue;
		out.push({ id, name, description: text(r.description) ?? '', uri: text(r.uri) ?? '', username: text(r.username) ?? '' });
	}
	return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function toCatalog(config: unknown, trains: unknown): CatalogSettings | null {
	const c = obj(config);
	if (Object.keys(c).length === 0) return null;
	return {
		trains: arr(trains).filter((t): t is string => typeof t === 'string'),
		preferred: arr(c.preferred_trains).filter((t): t is string => typeof t === 'string'),
		location: text(c.location) ?? ''
	};
}

export function toAppsSettings(facts: {
	status: unknown;
	config: unknown;
	space: unknown;
	catalog: unknown;
	trains: unknown;
	images: unknown;
	registries: unknown;
	pools: string[];
	apps: string[];
	problems: string[];
	admin: boolean;
	now: number;
}): AppsSettingsResponse {
	const s = obj(facts.status);
	return {
		status: text(s.status) ? { state: String(s.status), description: text(s.description) ?? '' } : null,
		settings: toDockerSettings(facts.config),
		spaceAvailable: whole(facts.space),
		catalog: toCatalog(facts.catalog, facts.trains),
		images: facts.images === null ? null : toImages(facts.images),
		registries: facts.admin && facts.registries !== null ? toRegistries(facts.registries) : null,
		pools: facts.pools,
		apps: facts.apps,
		problems: facts.problems,
		readAt: facts.now
	};
}
