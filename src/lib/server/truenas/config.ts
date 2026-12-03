/**
 * Connection settings for one TrueNAS box, validated in one place for both the
 * SvelteKit server and the scripts in `scripts/`.
 */

export interface TlsSettings {
	/** Expected SHA-256 fingerprint of the box's certificate, as "AB:CD:..." (upper case). */
	fingerprint256?: string;
	/** Skip certificate verification entirely. Only for throwaway test boxes. */
	insecure?: boolean;
}

export interface TrueNASConfig {
	/** Host name or IP, optionally with ":port". Never includes a scheme. */
	host: string;
	apiKey: string;
	tls: TlsSettings;
}

export class ConfigError extends Error {
	override name = 'ConfigError';
}

export interface RawEnv {
	TRUENAS_HOST?: string | undefined;
	TRUENAS_API_KEY?: string | undefined;
	TRUENAS_TLS_FINGERPRINT?: string | undefined;
	TRUENAS_TLS_INSECURE?: string | boolean | undefined;
}

/**
 * Normalizes a certificate fingerprint written as "sha256:ab:cd...", "AB CD ..." or "abcd..."
 * to Node's `fingerprint256` format ("AB:CD:...").
 */
export function normalizeFingerprint(value: string): string {
	const hex = value
		.trim()
		.replace(/^sha-?256[:=]\s*/i, '')
		.replace(/[\s:]/g, '')
		.toUpperCase();
	if (!/^[0-9A-F]{64}$/.test(hex)) {
		throw new ConfigError(
			'TRUENAS_TLS_FINGERPRINT must be a SHA-256 fingerprint (64 hex digits). Run "npm run tls:fingerprint" to read it from the box.'
		);
	}
	return hex.match(/../g)!.join(':');
}

/** Strips an https:// or wss:// prefix and any path. Refuses plain-text schemes. */
export function normalizeHost(value: string): string {
	let host = value.trim();
	const scheme = /^([a-z]+):\/\//i.exec(host)?.[1]?.toLowerCase();
	if (scheme === 'http' || scheme === 'ws') {
		// TrueNAS revokes an API key that is ever sent over an unencrypted connection.
		throw new ConfigError(
			`TRUENAS_HOST uses ${scheme}://. Remora only connects over TLS, because TrueNAS revokes API keys sent in plain text. Use just the host name, e.g. "file03".`
		);
	}
	if (scheme) host = host.slice(scheme.length + 3);
	host = host.replace(/\/.*$/, '');
	if (!/^[a-z0-9.\-\[\]:]+$/i.test(host)) {
		throw new ConfigError(`TRUENAS_HOST ${JSON.stringify(value)} is not a valid host name.`);
	}
	return host;
}

function truthy(value: string | boolean | undefined): boolean {
	if (typeof value === 'boolean') return value;
	return value !== undefined && ['1', 'true', 'yes'].includes(value.trim().toLowerCase());
}

/** Parses host and TLS settings only (no API key needed), e.g. for reading the certificate. */
export function parseHostSettings(env: RawEnv): Omit<TrueNASConfig, 'apiKey'> {
	if (!env.TRUENAS_HOST?.trim()) {
		throw new ConfigError('TRUENAS_HOST is not set. Add it to .env (see .env.example).');
	}
	const host = normalizeHost(env.TRUENAS_HOST);
	const tls: TlsSettings = {};
	if (env.TRUENAS_TLS_FINGERPRINT?.trim()) {
		tls.fingerprint256 = normalizeFingerprint(env.TRUENAS_TLS_FINGERPRINT);
	} else if (truthy(env.TRUENAS_TLS_INSECURE)) {
		tls.insecure = true;
	}
	return { host, tls };
}

export function parseConfig(env: RawEnv): TrueNASConfig {
	const base = parseHostSettings(env);
	const apiKey = env.TRUENAS_API_KEY?.trim();
	if (!apiKey) {
		throw new ConfigError(
			'TRUENAS_API_KEY is not set. Create a read-only API key in TrueNAS and add it to .env.'
		);
	}
	return { ...base, apiKey };
}

export function apiUrl(host: string, apiVersion: string): string {
	return `wss://${host}/api/${apiVersion}`;
}
