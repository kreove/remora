/**
 * Getting a certificate for a server's web interface and using it: pure rules shared by the Network page's dialog and the server
 * (`server/certificate-writes.ts`).
 *
 * TrueNAS 27's API cannot make a self-signed certificate (it only imports one, makes a signing request, or asks an ACME service such as
 * Let's Encrypt), so "renewing" means getting a certificate from Let's Encrypt through a DNS challenge, which TrueNAS then renews by itself
 * before it ends, and making it the web interface's certificate. Remora never handles a DNS provider's login: the DNS authenticator is made in
 * TrueNAS and Remora only picks one that exists.
 */
import type { CertificateRow } from './network.ts';

export interface CertChoices {
	/** DNS authenticators that exist in TrueNAS (id and name only, never their settings). */
	authenticators: Array<{ id: number; name: string }>;
	/** ACME services TrueNAS offers (Let's Encrypt production and its test directory). */
	directories: Array<{ uri: string; label: string; staging: boolean }>;
	/** The host this server is reached at, as saved (no port). */
	host: string;
	/** False for an IP address: no ACME certificate can be made for one. */
	hostIsName: boolean;
	/** Whether Remora can change its own pinned certificate for this server (it cannot when the address comes from the deployment's settings). */
	canSwitch: boolean;
	cannotSwitchWhy: string | null;
	/** A name for the new certificate that is not taken. */
	suggestedName: string;
	/** What the person agrees to by asking for a certificate. */
	termsUrl: string;
}

export const LETS_ENCRYPT_TERMS = 'https://letsencrypt.org/repository/';
export const MAX_DOMAINS = 5;
/** TrueNAS puts the web interface back on the old certificate this long after the switch, unless Remora confirms the new one works. */
export const ROLLBACK_SECONDS = 180;

/** The host name or address of a saved host ("file03.example.com:443", "[fd00::1]:8443"), without the port. */
export function hostName(hostWithPort: string): string {
	const h = hostWithPort.trim();
	const v6 = /^\[([^\]]+)\](?::\d+)?$/.exec(h);
	if (v6) return v6[1]!.toLowerCase();
	return h.replace(/:\d+$/, '').toLowerCase();
}

export const isStagingDirectory = (uri: string | null | undefined): boolean => /staging/i.test(uri ?? '');

/** "AB:CD:…" whatever the spelling, so fingerprints from different places compare. */
export function normalizeFingerprint(text: string | null | undefined): string | null {
	const hex = (text ?? '').replace(/[^0-9a-f]/gi, '').toUpperCase();
	return hex.length >= 40 && hex.length % 2 === 0 ? (hex.match(/../g) as string[]).join(':') : null;
}

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export function isIpAddress(host: string): boolean {
	return IPV4.test(host) || host.includes(':');
}

/** A name an ACME service can issue a certificate for: a plain DNS name (no wildcard, no address) of at least two labels. */
export function domainProblem(name: string): string | null {
	if (!name) return 'A name is empty.';
	if (name.includes('*')) return `${name}: wildcard names are not supported here.`;
	if (isIpAddress(name)) return `${name}: a certificate for an IP address can't be had from Let's Encrypt.`;
	if (name.length > 253) return `${name} is too long.`;
	const labels = name.split('.');
	if (labels.length < 2) return `${name}: give the full name, like file01.example.com.`;
	if (!labels.every((l) => LABEL.test(l))) return `${name} is not a valid host name (letters, digits and dashes between dots).`;
	if (/^\d+$/.test(labels.at(-1)!)) return `${name} is not a valid host name.`;
	return null;
}

/** Names typed one per line or separated by commas or spaces; lower case, no repeats, in the order given. */
export function parseDomains(text: string): string[] {
	const seen = new Set<string>();
	for (const part of text.split(/[\s,;]+/)) {
		const d = part.trim().toLowerCase().replace(/\.$/, '');
		if (d) seen.add(d);
	}
	return [...seen];
}

export function domainsProblem(domains: readonly string[]): string | null {
	if (domains.length === 0) return 'Give at least one name for the certificate.';
	if (domains.length > MAX_DOMAINS) return `At most ${MAX_DOMAINS} names.`;
	for (const d of domains) {
		const p = domainProblem(d);
		if (p) return p;
	}
	return null;
}

/** TrueNAS keeps a certificate's name to letters, digits, dashes and underscores. */
export function certNameProblem(name: string, taken: readonly string[]): string | null {
	if (!name) return 'Give the certificate a name.';
	if (name.length > 60) return 'The name can be at most 60 characters.';
	if (!/^[A-Za-z0-9_-]+$/.test(name)) return 'The name can hold only letters, digits, dashes and underscores.';
	if (taken.includes(name)) return `There is already a certificate named ${name}.`;
	return null;
}

/** `remora-file03-ad-doman-dk-20261215`, and a number after it when that is taken. */
export function suggestCertName(host: string, taken: readonly string[], now: number): string {
	const base = `remora-${host.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${new Date(now).toISOString().slice(0, 10).replace(/-/g, '')}`.slice(0, 54);
	if (!taken.includes(base)) return base;
	for (let i = 2; i < 100; i++) if (!taken.includes(`${base}-${i}`)) return `${base}-${i}`;
	return base;
}

const stripKind = (name: string): string => name.replace(/^(?:DNS|IP Address|IP):/i, '').trim().toLowerCase();

/** Whether a certificate is good for a host name or address: its common name or one of its alternative names, a wildcard covering one label. */
export function coversHost(cert: Pick<CertificateRow, 'commonName' | 'san'>, host: string): boolean {
	const want = host.toLowerCase();
	const names = [...cert.san.map(stripKind), ...(cert.commonName ? [cert.commonName.toLowerCase()] : [])];
	return names.some((n) => {
		if (n === want) return true;
		if (!n.startsWith('*.') || isIpAddress(want)) return false;
		const rest = want.split('.').slice(1).join('.');
		return rest === n.slice(2);
	});
}

/**
 * How Remora should trust the server once the web interface presents this certificate: `chain` (no pin: it must chain to a public authority, which
 * keeps working when TrueNAS renews the certificate and its fingerprint changes) for a certificate from Let's Encrypt's production service,
 * otherwise `pin` (its fingerprint).
 */
export function trustAfterSwitch(cert: Pick<CertificateRow, 'acmeUri'>): 'chain' | 'pin' {
	return cert.acmeUri && !isStagingDirectory(cert.acmeUri) ? 'chain' : 'pin';
}

/** Why a certificate can't be made the web interface's, or null when it can. */
export function useProblem(cert: CertificateRow, host: string, now: number): string | null {
	if (cert.kind === 'csr') return 'This is a signing request, not a certificate yet.';
	if (cert.kind === 'ca') return 'This is a certificate authority, not a server certificate.';
	if (cert.usedByUi) return 'The web interface already uses this certificate.';
	if (cert.expired || (cert.validUntil !== null && cert.validUntil <= now)) return 'This certificate has expired.';
	if (cert.validFrom !== null && cert.validFrom > now) return 'This certificate is not valid yet.';
	if (isStagingDirectory(cert.acmeUri)) return "This one came from Let's Encrypt's test directory, which no browser and no program trusts.";
	if (!cert.fingerprint) return 'TrueNAS gave no fingerprint for this certificate.';
	if (!coversHost(cert, host)) return `It is not made for ${host} (its names: ${[...cert.san, ...(cert.commonName ? [cert.commonName] : [])].map(stripKind).join(', ') || 'none'}), so Remora and browsers would refuse it there.`;
	return null;
}
