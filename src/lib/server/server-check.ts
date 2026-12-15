/**
 * What the Servers page asks before a server is saved: can Remora reach it, does it trust the certificate, does it serve the API
 * version Remora is pinned to, do the keys log in, and what can each key do. Nothing here changes anything on the box: it logs in,
 * reads who the key is (`auth.me`) and the host name and version (`system.info`), and logs out.
 *
 * A read key should hold only Read-Only Administrator; a key that can change things is reported, because Remora's read connection
 * would then hold more rights than it ever uses (the allowlist still holds, but the box would let a leaked key do more).
 */
import tls from 'node:tls';
import { isIP } from 'node:net';
import { API_VERSION } from '../api/generated/index.ts';
import { fetchApiVersions } from './truenas/apiversions.ts';
import type { CertificateInfo, KeyReport, ServerCheck } from '../servers.ts';
import { apiUrl, ConfigError, parseConfig, type TrueNASConfig } from './truenas/config.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';

export type { CertificateInfo, KeyReport, ServerCheck };

const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };

/** Roles that can change things: everything that is not a read role or Read-Only Administrator. */
export function riskyRoles(roles: readonly string[]): string[] {
	return roles.filter((r) => r !== 'READONLY_ADMIN' && !/_READ$/.test(r));
}

/** The user and roles from an `auth.me` answer. */
export function toKeyReport(me: unknown): KeyReport {
	const m = (me && typeof me === 'object' ? me : {}) as { pw_name?: unknown; privilege?: { roles?: { $set?: unknown } } };
	const set = m.privilege?.roles?.$set;
	const roles = Array.isArray(set) ? set.filter((r): r is string => typeof r === 'string').sort() : [];
	return { user: typeof m.pw_name === 'string' ? m.pw_name : '?', roles, risky: riskyRoles(roles) };
}

/** Logs in with a key, reads `auth.me` and, when asked, `system.info`; always disconnects. */
async function inspect(cfg: TrueNASConfig, withInfo: boolean): Promise<{ me: KeyReport; info: { hostname: string | null; version: string | null } | null }> {
	const conn = new TrueNASConnection({ url: apiUrl(cfg.host, API_VERSION), apiKey: cfg.apiKey, tls: cfg.tls, logger: quiet, backoff: { initialMs: 60_000, maxMs: 60_000 }, callTimeoutMs: 20_000 });
	// The first problem is the answer (a rejected key, an unreachable host): waiting for the reconnect timer would only make the page slow.
	const failed = new Promise<never>((_, reject) => conn.on('problem', (p: { message: string }) => reject(new Error(p.message))));
	failed.catch(() => {});
	conn.start();
	try {
		await Promise.race([conn.waitUntilReady(15_000), failed]);
		const me = toKeyReport(await conn.call('auth.me', []));
		let info: { hostname: string | null; version: string | null } | null = null;
		if (withInfo) {
			const i = (await conn.call('system.info', [])) as { hostname?: unknown; version?: unknown } | null;
			info = { hostname: typeof i?.hostname === 'string' ? i.hostname : null, version: typeof i?.version === 'string' ? i.version : null };
		}
		return { me, info };
	} finally {
		await conn.stop().catch(() => {});
	}
}

/** Keys are never in a message: the connection's errors name the host and the reason only, and this drops anything that looks like one. */
function reason(err: unknown, secrets: readonly string[]): string {
	let m = err instanceof Error ? err.message : String(err);
	for (const s of secrets) if (s) m = m.split(s).join('…');
	return m.length > 300 ? `${m.slice(0, 297)}…` : m;
}

export async function checkServer(input: { host: string; fingerprint: string; readKey: string; writeKey: string | null }): Promise<ServerCheck> {
	const out: ServerCheck = { ok: false, problem: null, hostname: null, version: null, apiVersions: null, supportsPinned: false, read: null, write: null, warnings: [] };
	const secrets = [input.readKey, input.writeKey ?? ''];
	let cfg: TrueNASConfig;
	try {
		cfg = parseConfig({ TRUENAS_HOST: input.host, TRUENAS_API_KEY: input.readKey, TRUENAS_TLS_FINGERPRINT: input.fingerprint || undefined });
	} catch (err) {
		out.problem = err instanceof ConfigError ? err.message : reason(err, secrets);
		return out;
	}
	try {
		const versions = await fetchApiVersions(cfg.host, cfg.tls);
		out.apiVersions = versions.available;
		out.supportsPinned = versions.available.includes(API_VERSION);
	} catch (err) {
		out.problem = `Could not reach ${cfg.host} over HTTPS: ${reason(err, secrets)}`;
		return out;
	}
	if (!out.supportsPinned) {
		out.problem = `${cfg.host} does not serve API ${API_VERSION}, which this version of Remora is built for (it offers ${out.apiVersions!.slice(0, 3).join(', ')}${out.apiVersions!.length > 3 ? ', …' : ''}). It needs a newer TrueNAS release.`;
		return out;
	}
	try {
		const r = await inspect(cfg, true);
		out.read = r.me;
		out.hostname = r.info?.hostname ?? null;
		out.version = r.info?.version ?? null;
	} catch (err) {
		out.problem = `The read key was not accepted: ${reason(err, secrets)}`;
		return out;
	}
	if (out.read.risky.length) out.warnings.push(`The read key (user ${out.read.user}) can also change things on the box (${out.read.risky.slice(0, 5).join(', ')}${out.read.risky.length > 5 ? ', …' : ''}). Remora only reads with it, but give it a user that holds only the Read-Only Administrator role.`);
	if (!out.read.roles.includes('READONLY_ADMIN')) out.warnings.push(`The read key (user ${out.read.user}) does not hold Read-Only Administrator, so some pages may not be able to read what they need.`);
	if (input.writeKey) {
		try {
			out.write = (await inspect({ ...cfg, apiKey: input.writeKey }, false)).me;
			if (out.write.roles.includes('FULL_ADMIN')) out.warnings.push(`The write key (user ${out.write.user}) is a full administrator. Unless you chose that on purpose (TrueNAS 27 has no smaller role for apps, pool changes or deletes), give Remora a user with only the roles of the features you want to use.`);
			if (out.write.user === out.read.user) out.warnings.push('The read and write keys belong to the same TrueNAS user. Use two users, so that the read connection can never change anything.');
		} catch (err) {
			out.problem = `The write key was not accepted: ${reason(err, secrets)}`;
			return out;
		}
	}
	out.ok = true;
	return out;
}

/** The certificate a host presents, read without trusting it, so an admin can compare it with the one TrueNAS shows and pin it. */
export function readCertificate(hostWithPort: string): Promise<CertificateInfo> {
	let cfg: TrueNASConfig;
	try {
		cfg = parseConfig({ TRUENAS_HOST: hostWithPort, TRUENAS_API_KEY: 'placeholder-not-used' });
	} catch (err) {
		return Promise.reject(err instanceof ConfigError ? new Error(err.message) : err);
	}
	const m = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(cfg.host);
	if (!m) return Promise.reject(new Error(`Cannot read the host ${cfg.host}`));
	const hostname = m[1]!;
	const port = m[2] ? Number(m[2]) : 443;
	return new Promise((resolve, reject) => {
		const socket = tls.connect({ host: hostname, port, servername: isIP(hostname) ? undefined : hostname, rejectUnauthorized: false, timeout: 10_000 }, () => {
			const c = socket.getPeerCertificate();
			socket.end();
			const fmt = (o: object | undefined) =>
				Object.entries(o ?? {})
					.map(([k, v]) => `${k}=${String(v)}`)
					.join(', ');
			resolve({ fingerprint256: c.fingerprint256, fingerprint: c.fingerprint, subject: fmt(c.subject), issuer: fmt(c.issuer), validFrom: c.valid_from, validTo: c.valid_to, selfSigned: fmt(c.subject) === fmt(c.issuer) });
		});
		socket.on('timeout', () => socket.destroy(new Error(`The TLS connection to ${cfg.host} timed out`)));
		socket.on('error', reject);
	});
}
