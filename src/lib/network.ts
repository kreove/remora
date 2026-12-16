/**
 * The Network page: interfaces (link, speed, addresses), the settings that matter for reaching things (host name, gateway,
 * name servers) and every certificate TrueNAS holds with when it runs out. Read-only. Pure types and helpers shared by the server
 * (`server/network.ts`) and the browser.
 *
 * Never carried: MAC addresses, certificate bodies or private keys, the proxy setting (it can hold a password).
 */

import type { Cidr } from './net-edit.ts';

export type InterfaceKind = 'physical' | 'vlan' | 'bridge' | 'lag' | 'other';

export interface NetInterface {
	name: string;
	kind: InterfaceKind;
	description: string;
	up: boolean;
	/** "10000Mb/s Direct Attach Copper": what the link negotiated. Null when down or unknown. */
	media: string | null;
	mtu: number | null;
	/** Configured addresses with their prefix length (not the automatic link-local ones). */
	addresses: string[];
	dhcp: boolean;
	/** VLAN: the interface it rides on and its tag. */
	parent: string | null;
	vlan: number | null;
	/** Bridge members or link-aggregation ports. */
	members: string[];
	/** Static addresses, structured (no link-local ones): what the editor starts from. */
	aliases: Cidr[];
	ipv4Dhcp: boolean;
	ipv6Auto: boolean;
	/** The MTU set in the configuration (null = the default), as against `mtu`, which is what the link runs with. */
	configuredMtu: number | null;
	vlanPcp: number | null;
	bridge: { stp: boolean; learning: boolean } | null;
	lag: { protocol: string; hashPolicy: string | null; lacpduRate: string | null } | null;
}

export interface StaticRoute {
	id: number;
	destination: string;
	gateway: string;
	description: string;
}

export interface NetSettings {
	hostname: string | null;
	domain: string | null;
	gateway4: string | null;
	gateway6: string | null;
	nameservers: string[];
	searchDomains: string[];
}

export interface CertificateRow {
	id: number;
	name: string;
	/** CERTIFICATE, CA or a signing request. */
	kind: 'certificate' | 'ca' | 'csr';
	commonName: string | null;
	san: string[];
	/** "RSA 2048", "EC secp384r1". */
	key: string | null;
	validFrom: number | null;
	validUntil: number | null;
	expired: boolean;
	/** Whole days to the end of validity; negative once expired. Null when the date is not known. */
	daysLeft: number | null;
	/** TrueNAS's fingerprint of the certificate (SHA-1, "AB:CD:…"): what tells a certificate apart from another, nothing secret. */
	fingerprint: string | null;
	/** The ACME service it came from (Let's Encrypt…), which makes TrueNAS renew it by itself; null for any other. */
	acmeUri: string | null;
	/** Days before the end that TrueNAS tries to renew an ACME certificate. */
	renewDays: number | null;
	/** The web interface of this server presents it right now (matched by fingerprint with what Remora's own connection saw). */
	usedByUi: boolean;
}

export interface NetworkNote {
	tone: 'bad' | 'warn' | 'info';
	text: string;
}

export interface NetworkResponse {
	interfaces: NetInterface[];
	settings: NetSettings | null;
	/** Null when TrueNAS could not be asked (listed under problems). */
	routes: StaticRoute[] | null;
	certificates: CertificateRow[];
	notes: NetworkNote[];
	problems: string[];
	readAt: number;
}

const DAY_MS = 86_400_000;

/** Certificates are noted from this long before they end (amber), and red inside the second figure. */
export const CERT_WARN_DAYS = 30;
export const CERT_URGENT_DAYS = 7;

/** TrueNAS writes dates like "Sat Jan 30 21:16:41 2027" (UTC, no zone). */
export function parseCertDate(text: unknown): number | null {
	if (typeof text !== 'string' || !text.trim()) return null;
	const at = Date.parse(/(?:Z|UTC|GMT|[+-]\d{2}:?\d{2})$/.test(text.trim()) ? text : `${text.trim()} UTC`);
	return Number.isFinite(at) ? at : null;
}

export function daysUntil(at: number | null, now: number): number | null {
	return at === null ? null : Math.ceil((at - now) / DAY_MS);
}

/** What stands out about a certificate: ended, or ending soon. */
export function certificateNote(c: Pick<CertificateRow, 'name' | 'kind' | 'expired' | 'daysLeft' | 'validUntil'>): NetworkNote | null {
	if (c.kind === 'csr' || c.daysLeft === null) return null;
	const date = c.validUntil === null ? '' : ` on ${new Date(c.validUntil).toISOString().slice(0, 10)}`;
	if (c.expired || c.daysLeft <= 0) return { tone: 'bad', text: `Certificate ${c.name} expired${date}.` };
	if (c.daysLeft <= CERT_WARN_DAYS) return { tone: c.daysLeft <= CERT_URGENT_DAYS ? 'bad' : 'warn', text: `Certificate ${c.name} expires${date} (${c.daysLeft === 1 ? 'tomorrow' : `in ${c.daysLeft} days`}).` };
	return null;
}

/** An interface with an address that has no link: whatever uses it cannot be reached. */
export function interfaceNote(i: Pick<NetInterface, 'name' | 'up' | 'addresses' | 'dhcp' | 'description'>): NetworkNote | null {
	if (i.up || (!i.addresses.length && !i.dhcp)) return null;
	return { tone: 'bad', text: `${i.name}${i.description ? ` (${i.description})` : ''} has no link but is set up with ${i.addresses.length ? i.addresses.join(', ') : 'an address from DHCP'}.` };
}
