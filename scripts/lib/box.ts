/**
 * Helpers shared by the scripts that talk to a real TrueNAS box.
 * Run them through npm (e.g. `npm run api:generate`), which loads `.env`.
 */
import tls from 'node:tls';
import { isIP } from 'node:net';
import { fetchApiVersions } from '../../src/lib/server/truenas/apiversions.ts';
import { apiUrl, ConfigError, parseConfig, type TlsSettings } from '../../src/lib/server/truenas/config.ts';
import { TrueNASConnection, type Logger } from '../../src/lib/server/truenas/connection.ts';
import { isApiVersion } from '../../src/lib/server/truenas/version.ts';

export const scriptLogger: Logger = {
	debug: () => {},
	info: (m) => console.log(`  ${m}`),
	warn: (m) => console.warn(`  ! ${m}`),
	error: (m) => console.error(`  x ${m}`)
};

/** Reads `--name value` or `--name=value` from argv. */
export function arg(name: string): string | undefined {
	const argv = process.argv.slice(2);
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]!;
		if (a === `--${name}`) return argv[i + 1];
		if (a.startsWith(`--${name}=`)) return a.slice(name.length + 3);
	}
	return undefined;
}

export function flag(name: string): boolean {
	return process.argv.slice(2).includes(`--${name}`);
}

export function splitHost(host: string): { hostname: string; port: number } {
	const m = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(host);
	if (!m) throw new ConfigError(`Cannot parse host ${host}`);
	return { hostname: m[1]!, port: m[2] ? Number(m[2]) : 443 };
}

export interface PeerCertificateInfo {
	subject: string;
	issuer: string;
	validFrom: string;
	validTo: string;
	fingerprint256: string;
}

/** Opens a TLS connection without verifying it and returns the certificate it presents. */
export function readPeerCertificate(host: string): Promise<PeerCertificateInfo> {
	const { hostname, port } = splitHost(host);
	return new Promise((resolve, reject) => {
		const socket = tls.connect(
			{ host: hostname, port, servername: isIP(hostname) ? undefined : hostname, rejectUnauthorized: false, timeout: 10_000 },
			() => {
				const cert = socket.getPeerCertificate();
				socket.end();
				const fmt = (o: object | undefined) =>
					Object.entries(o ?? {})
						.map(([k, v]) => `${k}=${v}`)
						.join(', ');
				resolve({
					subject: fmt(cert.subject),
					issuer: fmt(cert.issuer),
					validFrom: cert.valid_from,
					validTo: cert.valid_to,
					fingerprint256: cert.fingerprint256
				});
			}
		);
		socket.on('timeout', () => socket.destroy(new Error(`TLS connection to ${host} timed out`)));
		socket.on('error', reject);
	});
}

/**
 * Finds the API version to pin, in order: `--api-version`, `TRUENAS_API_VERSION`, or the
 * version the box's own API docs (served without login at /api/docs/) mark as current.
 * This avoids ever opening the `/api/current` WebSocket.
 */
export async function resolveApiVersion(host: string, tlsSettings: TlsSettings): Promise<string> {
	const explicit = arg('api-version') ?? process.env.TRUENAS_API_VERSION;
	if (explicit) {
		const v = explicit.startsWith('v') ? explicit : `v${explicit}`;
		if (!isApiVersion(v)) throw new ConfigError(`Invalid API version ${explicit}`);
		return v;
	}
	try {
		return (await fetchApiVersions(host, tlsSettings)).current;
	} catch (err) {
		throw new Error(`${(err as Error).message}. Pass --api-version vXX.YY.Z`);
	}
}

/** Connects to the pinned versioned endpoint and logs in. */
export async function connectToBox(): Promise<{ conn: TrueNASConnection; apiVersion: string; host: string }> {
	const cfg = parseConfig(process.env);
	const apiVersion = await resolveApiVersion(cfg.host, cfg.tls);
	const conn = new TrueNASConnection({
		url: apiUrl(cfg.host, apiVersion),
		apiKey: cfg.apiKey,
		tls: cfg.tls,
		logger: scriptLogger,
		backoff: { initialMs: 1000, maxMs: 5000 },
		callTimeoutMs: 120_000
	});
	conn.start();
	try {
		await conn.waitUntilReady(20_000);
	} catch (err) {
		await conn.stop();
		throw err;
	}
	return { conn, apiVersion, host: cfg.host };
}

export async function main(fn: () => Promise<void>): Promise<void> {
	try {
		await fn();
	} catch (err) {
		const e = err as Error;
		console.error(`\n${e.name === 'ConfigError' ? '' : `${e.name}: `}${e.message}`);
		process.exitCode = 1;
	}
}
