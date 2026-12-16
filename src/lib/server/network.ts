/**
 * Turns TrueNAS's interface, network settings and certificate answers into what the Network page shows (`lib/network.ts`).
 * Read defensively: a missing field is a missing value, never a crash. Only the fields asked for in `queries.ts` ever arrive,
 * and nothing secret is among them.
 */
import { normalizeFingerprint } from '../cert-switch.ts';
import { parseCidr, type Cidr } from '../net-edit.ts';
import { certificateNote, daysUntil, interfaceNote, parseCertDate, type CertificateRow, type InterfaceKind, type NetInterface, type NetSettings, type NetworkNote, type NetworkResponse, type StaticRoute } from '../network.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const whole = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);

const KINDS: Record<string, InterfaceKind> = { PHYSICAL: 'physical', VLAN: 'vlan', BRIDGE: 'bridge', LINK_AGGREGATION: 'lag' };

/** fe80::/10 addresses exist on every interface and say nothing about how the box is set up. */
const linkLocal = (address: string): boolean => /^fe[89ab][0-9a-f]:/i.test(address);

export function toInterfaces(rows: unknown): NetInterface[] {
	const out: NetInterface[] = [];
	for (const raw of arr(rows)) {
		const r = obj(raw);
		const name = text(r.name) ?? text(r.id);
		if (!name) continue;
		const state = obj(r.state);
		const up = state.link_state === 'LINK_STATE_UP';
		const shown = arr(r.aliases)
			.map((a) => obj(a))
			.filter((a) => typeof a.address === 'string' && !linkLocal(a.address));
		const addresses = shown.map((a) => `${a.address as string}${whole(a.netmask) !== null ? `/${whole(a.netmask)}` : ''}`);
		const aliases = addresses.map((a) => parseCidr(a)).filter((c): c is Cidr => typeof c !== 'string');
		const type = String(r.type);
		out.push({
			name,
			kind: KINDS[String(r.type)] ?? 'other',
			description: text(r.description) ?? '',
			up,
			media: up ? text(state.active_media_subtype) : null,
			mtu: whole(r.mtu) ?? whole(state.mtu),
			addresses,
			dhcp: r.ipv4_dhcp === true || r.ipv6_auto === true,
			parent: text(r.vlan_parent_interface),
			vlan: whole(r.vlan_tag),
			members: [...arr(r.bridge_members), ...arr(r.lag_ports)].filter((m): m is string => typeof m === 'string'),
			aliases,
			ipv4Dhcp: r.ipv4_dhcp === true,
			ipv6Auto: r.ipv6_auto === true,
			configuredMtu: whole(r.mtu),
			vlanPcp: whole(r.vlan_pcp),
			bridge: type === 'BRIDGE' ? { stp: r.stp === true, learning: r.enable_learning !== false } : null,
			lag: type === 'LINK_AGGREGATION' ? { protocol: text(r.lag_protocol) ?? 'NONE', hashPolicy: text(r.xmit_hash_policy), lacpduRate: text(r.lacpdu_rate) } : null
		});
	}
	// the ones in use first (a link and an address), then by name
	const rank = (i: NetInterface) => (i.up && (i.addresses.length || i.dhcp) ? 0 : i.up ? 1 : 2);
	return out.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

export function toSettings(raw: unknown): NetSettings | null {
	const c = obj(raw);
	if (!Object.keys(c).length) return null;
	return {
		hostname: text(c.hostname),
		domain: text(c.domain),
		gateway4: text(c.ipv4gateway),
		gateway6: text(c.ipv6gateway),
		nameservers: [c.nameserver1, c.nameserver2, c.nameserver3].map(text).filter((s): s is string => s !== null),
		searchDomains: arr(c.domains).filter((d): d is string => typeof d === 'string' && d !== '')
	};
}

export function toRoutes(rows: unknown): StaticRoute[] {
	const out: StaticRoute[] = [];
	for (const raw of arr(rows)) {
		const r = obj(raw);
		const id = whole(r.id);
		const destination = text(r.destination);
		const gateway = text(r.gateway);
		if (id === null || !destination || !gateway) continue;
		out.push({ id, destination, gateway, description: text(r.description) ?? '' });
	}
	return out.sort((a, b) => a.destination.localeCompare(b.destination, undefined, { numeric: true }) || a.id - b.id);
}

/** `uiFingerprint`: the SHA-1 fingerprint of the certificate the connection to this server was shown, to tell which one the web interface uses. */
export function toCertificates(rows: unknown, now: number, uiFingerprint: string | null = null): CertificateRow[] {
	const out: CertificateRow[] = [];
	for (const raw of arr(rows)) {
		const r = obj(raw);
		const id = whole(r.id);
		const name = text(r.name);
		if (id === null || !name) continue;
		const validUntil = parseCertDate(r.until);
		const type = String(r.cert_type ?? '').toUpperCase();
		const keyType = text(r.key_type);
		const fingerprint = normalizeFingerprint(text(r.fingerprint));
		out.push({
			id,
			name,
			kind: r.cert_type_CSR === true || type === 'CSR' ? 'csr' : type === 'CA' ? 'ca' : 'certificate',
			commonName: text(r.common),
			san: arr(r.san).filter((s): s is string => typeof s === 'string'),
			key: keyType ? `${keyType}${whole(r.key_length) ? ` ${whole(r.key_length)}` : ''}` : null,
			validFrom: parseCertDate(r.from),
			validUntil,
			expired: r.expired === true,
			daysLeft: daysUntil(validUntil, now),
			fingerprint,
			acmeUri: text(r.acme_uri),
			renewDays: whole(r.renew_days) !== null && text(r.acme_uri) ? whole(r.renew_days) : null,
			usedByUi: fingerprint !== null && fingerprint === normalizeFingerprint(uiFingerprint)
		});
	}
	// what ends first at the top, signing requests (no dates) last
	return out.sort((a, b) => (a.validUntil ?? Infinity) - (b.validUntil ?? Infinity) || a.name.localeCompare(b.name));
}

export interface NetworkFacts {
	interfaces: unknown;
	settings: unknown;
	/** `staticroute.query`; undefined when it was not asked, null when it failed. */
	routes?: unknown;
	certificates: unknown;
	problems: string[];
	/** SHA-1 fingerprint of the certificate Remora's connection to this server was shown. */
	uiFingerprint?: string | null;
}

export function toNetwork(facts: NetworkFacts, now = Date.now()): NetworkResponse {
	const interfaces = toInterfaces(facts.interfaces);
	const certificates = toCertificates(facts.certificates, now, normalizeFingerprint(facts.uiFingerprint));
	const notes: NetworkNote[] = [];
	for (const i of interfaces) {
		const n = interfaceNote(i);
		if (n) notes.push(n);
	}
	for (const c of certificates) {
		const n = certificateNote(c);
		if (n) notes.push(n);
	}
	return { interfaces, settings: toSettings(facts.settings), routes: facts.routes === undefined || facts.routes === null ? null : toRoutes(facts.routes), certificates, notes, problems: facts.problems, readAt: now };
}
