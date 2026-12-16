/**
 * The Apps settings page: the Docker service TrueNAS runs apps on (which pool, address pools, registry mirrors, image update checks), the catalog's
 * trains, the container images on the box and the registries TrueNAS pulls from. Types and the rules the form and the server share (pure).
 */
import { isIPv4, isIPv6 } from './net-edit.ts';

export type DockerState = 'PENDING' | 'RUNNING' | 'STOPPED' | 'INITIALIZING' | 'STOPPING' | 'UNCONFIGURED' | 'FAILED' | 'MIGRATING' | 'MIGRATION_FAILED';

/** States in which a change to the Docker service is safe to ask for: nothing is starting, stopping or moving. */
export const SETTLED_STATES: readonly DockerState[] = ['RUNNING', 'STOPPED', 'UNCONFIGURED', 'FAILED', 'MIGRATION_FAILED'];

export interface AddressPool {
	/** "172.17.0.0/12" */
	base: string;
	/** The size of the networks handed out of it (a prefix length). */
	size: number;
}

export interface RegistryMirror {
	url: string;
	insecure: boolean;
}

export interface DockerSettings {
	pool: string | null;
	dataset: string | null;
	enableImageUpdates: boolean;
	addressPools: AddressPool[];
	cidrV6: string;
	registryMirrors: RegistryMirror[];
}

export interface DockerImage {
	id: string;
	/** "repo:tag" references; empty for a dangling image. */
	tags: string[];
	size: number | null;
	created: number | null;
	dangling: boolean;
	updateAvailable: boolean;
}

export interface AppRegistry {
	id: number;
	name: string;
	description: string;
	uri: string;
	/** Never the password. */
	username: string;
}

export interface CatalogSettings {
	/** Every train the catalog has. */
	trains: string[];
	preferred: string[];
	location: string;
}

export interface AppsSettingsResponse {
	status: { state: DockerState | string; description: string } | null;
	settings: DockerSettings | null;
	/** Bytes apps can still use in the apps pool. */
	spaceAvailable: number | null;
	catalog: CatalogSettings | null;
	images: DockerImage[] | null;
	/** Null for people who are not admins, and when TrueNAS could not be asked. */
	registries: AppRegistry[] | null;
	/** Pools an apps pool can be chosen from. */
	pools: string[];
	/** Names of the installed apps (a change of pool or address pools touches all of them). */
	apps: string[];
	problems: string[];
	readAt: number;
}

// ---- rules ------------------------------------------------------------------------------------------------------------------

const prefixMax = (family: 4 | 6) => (family === 4 ? 32 : 128);

/** "address/prefix" of either family, the address being any (not only a network address: TrueNAS takes it as written). */
export function parseNetwork(text: string): { family: 4 | 6; address: string; prefix: number } | string {
	const t = text.trim();
	const m = /^([^/\s]+)\/(\d{1,3})$/.exec(t);
	if (!m) return `${t || 'The network'} must be written like 172.17.0.0/12.`;
	const address = m[1]!;
	const prefix = Number(m[2]);
	const family = isIPv4(address) ? 4 : isIPv6(address) ? 6 : null;
	if (!family) return `${address} is not an IP address.`;
	if (prefix > prefixMax(family)) return `The prefix of ${t} is at most ${prefixMax(family)}.`;
	return { family, address, prefix };
}

export const MAX_POOLS = 20;
export const MAX_MIRRORS = 10;

export function addressPoolProblem(p: AddressPool): string | null {
	const n = parseNetwork(p.base);
	if (typeof n === 'string') return n;
	if (n.prefix < 1) return `${p.base}: a pool of every address is not allowed.`;
	if (!Number.isInteger(p.size) || p.size < n.prefix || p.size > prefixMax(n.family)) return `${p.base}: the network size is a whole number from ${n.prefix} to ${prefixMax(n.family)}.`;
	return null;
}

export function addressPoolsProblem(pools: readonly AddressPool[]): string | null {
	if (pools.length > MAX_POOLS) return `At most ${MAX_POOLS} address pools.`;
	for (const p of pools) {
		const why = addressPoolProblem(p);
		if (why) return why;
	}
	const seen = new Set<string>();
	for (const p of pools) {
		const key = p.base.trim().toLowerCase();
		if (seen.has(key)) return `${p.base} is listed twice.`;
		seen.add(key);
	}
	return null;
}

export function cidrV6Problem(text: string): string | null {
	const n = parseNetwork(text);
	if (typeof n === 'string') return n;
	return n.family === 6 ? null : `${text.trim()} is not an IPv6 network.`;
}

export function mirrorProblem(m: RegistryMirror): string | null {
	const url = m.url.trim();
	if (url.length < 1 || url.length > 2083) return 'A registry mirror address is 1 to 2083 characters.';
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		return `${url} is not a web address (like https://mirror.example.com).`;
	}
	if (u.protocol !== 'https:' && u.protocol !== 'http:') return `${url}: a mirror is reached over https or http.`;
	if (u.username || u.password) return `${url}: put no login in the address.`;
	if (u.protocol === 'http:' && !m.insecure) return `${url} is not encrypted: tick that the connection is insecure, or use https.`;
	if (u.protocol === 'https:' && m.insecure) return `${url} is https: untick the insecure connection.`;
	return null;
}

export function mirrorsProblem(mirrors: readonly RegistryMirror[]): string | null {
	if (mirrors.length > MAX_MIRRORS) return `At most ${MAX_MIRRORS} registry mirrors.`;
	for (const m of mirrors) {
		const why = mirrorProblem(m);
		if (why) return why;
	}
	const seen = new Set<string>();
	for (const m of mirrors) {
		const key = m.url.trim().toLowerCase().replace(/\/+$/, '');
		if (seen.has(key)) return `${m.url} is listed twice.`;
		seen.add(key);
	}
	return null;
}

/** What differs between the settings now and the form (by the names the page uses). */
export type DockerField = 'image updates' | 'address pools' | 'IPv6 network' | 'registry mirrors';

const samePools = (a: readonly AddressPool[], b: readonly AddressPool[]) => a.length === b.length && a.every((p, i) => p.base.trim().toLowerCase() === b[i]!.base.trim().toLowerCase() && p.size === b[i]!.size);
const sameMirrors = (a: readonly RegistryMirror[], b: readonly RegistryMirror[]) => a.length === b.length && a.every((m, i) => m.url.trim() === b[i]!.url.trim() && m.insecure === b[i]!.insecure);

export function dockerChanged(current: DockerSettings, next: Pick<DockerSettings, 'enableImageUpdates' | 'addressPools' | 'cidrV6' | 'registryMirrors'>): DockerField[] {
	const out: DockerField[] = [];
	if (current.enableImageUpdates !== next.enableImageUpdates) out.push('image updates');
	if (!samePools(current.addressPools, next.addressPools)) out.push('address pools');
	if (current.cidrV6.trim().toLowerCase() !== next.cidrV6.trim().toLowerCase()) out.push('IPv6 network');
	if (!sameMirrors(current.registryMirrors, next.registryMirrors)) out.push('registry mirrors');
	return out;
}

/** Fields that make the Docker service restart (every app stops for a moment): everything but the image update check. */
export const RESTARTING_FIELDS: readonly DockerField[] = ['address pools', 'IPv6 network', 'registry mirrors'];

/** An image reference as `docker pull` takes it: [registry[:port]/]repository[:tag][@sha256:…]. */
export function imageRefProblem(ref: string): string | null {
	const r = ref.trim();
	if (!r) return 'Type the image to pull, like nginx:1.27 or ghcr.io/owner/app:latest.';
	if (r.length > 300) return 'The image reference is at most 300 characters.';
	if (/\s/.test(r)) return 'An image reference has no spaces.';
	if (!/^[a-z0-9][a-z0-9._:/@-]*$/i.test(r)) return 'An image reference is letters, digits and . _ - / : @ only.';
	if (r.includes('..') || r.startsWith('/') || r.endsWith('/') || r.endsWith(':') || r.includes('//')) return `${r} is not an image reference.`;
	return null;
}

export const REGISTRY_URI_DEFAULT = 'https://index.docker.io/v1/';

export function registryUriProblem(uri: string): string | null {
	const u = uri.trim();
	if (!u) return null;
	try {
		const p = new URL(u);
		if (p.protocol !== 'https:') return 'A registry with a login is reached over https.';
		if (p.username || p.password) return 'Put no login in the registry address.';
		return null;
	} catch {
		return `${u} is not a web address.`;
	}
}

export function registryNameProblem(name: string, others: readonly string[]): string | null {
	const n = name.trim();
	if (!n) return 'Give the registry a name.';
	if (n.length > 60 || /[\u0000-\u001f\u007f]/.test(n)) return 'The name is plain text of up to 60 characters.';
	if (others.some((o) => o.toLowerCase() === n.toLowerCase())) return `There is already a registry called ${n}.`;
	return null;
}
