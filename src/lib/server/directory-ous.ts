/**
 * Listing the organizational units of a domain, so a join can put the computer account in one (user's request 2026-12-17: "put the object in a specific OU, fetch the
 * directory using the administrative credentials entered"). TrueNAS has no call that lists OUs, so Remora asks a domain controller itself, in two steps:
 *   1. `certificate`: finds the domain's controllers (DNS SRV `_ldap._tcp.dc._msdcs.<domain>`, or the domain's own name when there is none) and reads the certificate the first one
 *      presents on LDAPS (port 636). No login is involved. The person compares the fingerprint and confirms it.
 *   2. `list`: with that host and fingerprint, the administrator's login and the domain: connects, checks the certificate is the confirmed one BEFORE sending anything, binds, runs one
 *      read-only search for organizational units (server/ldap.ts) and returns them as paths for the join form.
 * The browser never names a host Remora connects to except one the domain's own DNS lists, the port is always 636 and nothing but that one search is ever sent. The login is read
 * only from the request, used once, never stored, logged, audited or returned; at most 5 administrator logins per user per 10 minutes (shared with the other flows).
 */
import { promises as dns } from 'node:dns';
import { accountProblem, bindName, domainProblem, domainToBaseDn, ouPaths, type OrganizationalUnit } from '../directory.ts';
import { audit } from './audit.ts';
import { LdapError, listOrganizationalUnits, readLdapsCertificate, type OpenChannel } from './ldap.ts';
import { InputError } from './shares.ts';
import type { Actor } from './writer.ts';

export const LDAPS_PORT = 636;

export interface OuCertificate {
	host: string;
	port: number;
	fingerprint256: string;
	subject: string;
	issuer: string;
	validFrom: string;
	validTo: string;
}
export interface OuListing {
	units: OrganizationalUnit[];
	/** The domain controller stopped at its size limit, so the list is not complete. */
	truncated: boolean;
}

export type OuInput =
	| { action: 'certificate'; domain: string }
	| { action: 'list'; domain: string; host: string; fingerprint256: string; login: { username: string; password: string } };

export function parseOuInput(raw: unknown): OuInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('The request body must be a JSON object.');
	const b = raw as Record<string, unknown>;
	const action = b.action;
	if (action !== 'certificate' && action !== 'list') throw new InputError('Pick certificate or list.');
	const allowed = action === 'certificate' ? ['action', 'domain'] : ['action', 'domain', 'host', 'fingerprint256', 'credential'];
	const extra = Object.keys(b).filter((k) => !allowed.includes(k));
	if (extra.length) throw new InputError(`Not accepted here: ${extra.join(', ')}.`);
	const domain = typeof b.domain === 'string' ? b.domain.trim().toLowerCase() : '';
	const bad = domainProblem(domain);
	if (bad) throw new InputError(bad);
	if (action === 'certificate') return { action, domain };
	const host = typeof b.host === 'string' ? b.host.trim().toLowerCase() : '';
	const fingerprint256 = typeof b.fingerprint256 === 'string' ? b.fingerprint256.trim() : '';
	if (!host || !/^[a-z0-9.-]+$/.test(host)) throw new InputError('Look up the domain controller first.');
	if (!/^([0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/.test(fingerprint256)) throw new InputError('Confirm the domain controller certificate first.');
	const c = b.credential && typeof b.credential === 'object' && !Array.isArray(b.credential) ? (b.credential as Record<string, unknown>) : {};
	const extraCred = Object.keys(c).filter((k) => !['username', 'password'].includes(k));
	if (extraCred.length) throw new InputError(`Not accepted here: ${extraCred.join(', ')}.`);
	const username = typeof c.username === 'string' ? c.username.trim() : '';
	const password = typeof c.password === 'string' ? c.password : '';
	const problem = accountProblem(username, password);
	if (problem) throw new InputError(problem);
	return { action, domain, host, fingerprint256, login: { username, password } };
}

export type Resolver = (domain: string) => Promise<string[]>;

/** The domain controllers' host names, best first: from the domain's SRV records, else the domain's own name (which an AD DNS server answers with the controllers' addresses). */
export const findControllers: Resolver = async (domain) => {
	try {
		const records = await dns.resolveSrv(`_ldap._tcp.dc._msdcs.${domain}`);
		const hosts = records
			.sort((a, b) => a.priority - b.priority || b.weight - a.weight)
			.map((r) => r.name.replace(/\.$/, '').toLowerCase())
			.filter((h) => /^[a-z0-9.-]+$/.test(h));
		if (hosts.length) return [...new Set(hosts)].slice(0, 6);
	} catch {
		// no SRV records visible from here: fall back
	}
	return [domain];
};

/** Step 1: the certificate of the first domain controller that answers on LDAPS. */
export async function readControllerCertificate(domain: string, resolve: Resolver = findControllers, read: typeof readLdapsCertificate = readLdapsCertificate): Promise<OuCertificate> {
	const hosts = await resolve(domain);
	let last = '';
	for (const host of hosts) {
		try {
			const c = await read(host, LDAPS_PORT);
			if (!c.fingerprint256) continue;
			return { host, port: LDAPS_PORT, ...c };
		} catch (err) {
			last = err instanceof Error ? err.message : String(err);
		}
	}
	throw new InputError(`No domain controller of ${domain} answered on LDAPS (port ${LDAPS_PORT})${last ? ` (${last})` : ''}. LDAPS needs a certificate on the domain controller, and this server must be able to reach it.`);
}

/** Step 2: the OUs, with the administrator's login. Audited (the lookup uses the login), refused if the audit log can't be written. */
export async function listDomainOus(actor: Actor, input: Extract<OuInput, { action: 'list' }>, resolve: Resolver = findControllers, connect?: OpenChannel): Promise<OuListing> {
	const hosts = await resolve(input.domain);
	if (!hosts.includes(input.host)) throw new InputError(`${input.host} is not one of the domain controllers of ${input.domain}. Look up the certificate again.`);
	const target = `look up the organizational units of ${input.domain} on ${input.host} (as ${input.login.username})`;
	const entry = { user: actor, method: 'remora.directory', action: 'list organizational units', target } as const;
	audit({ ...entry, outcome: 'requested' });
	try {
		const result = await listOrganizationalUnits({ host: input.host, port: LDAPS_PORT, fingerprint256: input.fingerprint256, baseDn: domainToBaseDn(input.domain), bindName: bindName(input.login.username, input.domain), password: input.login.password, connect });
		const units = ouPaths(result.dns, input.domain);
		audit({ ...entry, outcome: 'ok' });
		return { units, truncated: result.truncated };
	} catch (err) {
		const message = err instanceof LdapError ? err.message : 'The lookup failed.';
		try {
			audit({ ...entry, outcome: 'failed', error: message.slice(0, 300) });
		} catch {
			// still on stdout
		}
		throw new InputError(message);
	}
}
