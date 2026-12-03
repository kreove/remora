/**
 * Which API versions a box serves. A TrueNAS release does not always bring a new API
 * version (25.10.8 still serves v25.10.5 as its newest), so the release number from
 * system.info cannot tell whether regenerating types would change anything.
 *
 * The box's API docs index (served without login at /api/docs/) lists every version it
 * serves and marks the newest as "(current)". Reading it never touches the /api/current
 * WebSocket endpoint.
 */
import https from 'node:https';
import type { TLSSocket } from 'node:tls';
import type { TlsSettings } from './config.ts';

export interface ApiVersions {
	/** Newest API version the box serves, e.g. "v25.10.5". */
	current: string;
	/** Every version listed, newest first as the box orders them. */
	available: string[];
}

/** HTTPS GET with the same TLS policy as the WebSocket connection (fingerprint pin, CA chain, or insecure). */
export function httpsGet(url: string, tls: TlsSettings, redirects = 3): Promise<{ url: string; status: number; body: string }> {
	return new Promise((resolve, reject) => {
		const pinned = tls.fingerprint256;
		// A fresh agent per request: a resumed TLS session (keep-alive or session cache) does not
		// expose the peer certificate, so the fingerprint could not be checked.
		const agent = new https.Agent({ keepAlive: false, maxCachedSessions: 0 });
		const req = https.get(url, { agent, rejectUnauthorized: !pinned && !tls.insecure, timeout: 10_000 }, (res) => {
			if (pinned) {
				const actual = (res.socket as TLSSocket).getPeerCertificate().fingerprint256;
				if (actual?.toUpperCase() !== pinned) {
					res.destroy();
					reject(new Error(`Certificate fingerprint ${actual} does not match TRUENAS_TLS_FINGERPRINT`));
					return;
				}
			}
			const location = res.headers.location;
			if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && location && redirects > 0) {
				res.resume();
				resolve(httpsGet(new URL(location, url).toString(), tls, redirects - 1));
				return;
			}
			let body = '';
			res.setEncoding('utf8');
			res.on('data', (chunk) => (body += chunk));
			res.on('end', () => resolve({ url, status: res.statusCode ?? 0, body }));
		});
		req.on('timeout', () => req.destroy(new Error(`GET ${url} timed out`)));
		req.on('error', reject);
	});
}

/** Parses the version picker of the API docs page. */
export function parseApiVersions(html: string): ApiVersions | null {
	const available = [...html.matchAll(/<option value="(v\d+(?:\.\d+)+)"/g)].map((m) => m[1]!);
	const current = /(v\d+(?:\.\d+)+) \(current\)/.exec(html)?.[1] ?? available[0];
	if (!current) return null;
	return { current, available: available.length ? available : [current] };
}

export async function fetchApiVersions(host: string, tls: TlsSettings): Promise<ApiVersions> {
	const { body, status } = await httpsGet(`https://${host}/api/docs/`, tls);
	const versions = status === 200 ? parseApiVersions(body) : null;
	if (!versions) throw new Error(`Could not read the API versions from https://${host}/api/docs/ (HTTP ${status})`);
	return versions;
}
