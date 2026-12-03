/**
 * The process-wide hub, created from the environment on first use.
 */
import { REMORA_FIXTURES, TRUENAS_API_KEY, TRUENAS_HOST, TRUENAS_TLS_FINGERPRINT, TRUENAS_TLS_INSECURE } from '$app/env/private';
import { resolve } from 'node:path';
import { API_VERSION } from '../api/generated/index.ts';
import { Hub } from './hub.ts';
import { fetchApiVersions } from './truenas/apiversions.ts';
import { apiUrl, parseConfig } from './truenas/config.ts';
import { consoleLogger, TrueNASConnection } from './truenas/connection.ts';
import { FixtureClient, loadFixtures } from './truenas/fixtures.ts';

const log = (m: string) => consoleLogger.info(m);

async function createHub(): Promise<Hub> {
	if (REMORA_FIXTURES) {
		const dir = resolve(REMORA_FIXTURES);
		const fixtures = await loadFixtures(dir);
		log(`serving fixtures from ${dir} (recorded ${fixtures.meta.recordedAt} from TrueNAS ${fixtures.meta.boxVersion})`);
		return new Hub({ client: new FixtureClient(fixtures), mode: 'fixtures', host: `fixtures (${fixtures.meta.apiVersion})`, log });
	}
	try {
		const cfg = parseConfig({
			TRUENAS_HOST,
			TRUENAS_API_KEY,
			TRUENAS_TLS_FINGERPRINT,
			TRUENAS_TLS_INSECURE
		});
		if (cfg.tls.insecure) consoleLogger.warn('TLS certificate verification is OFF (TRUENAS_TLS_INSECURE)');
		const client = new TrueNASConnection({ url: apiUrl(cfg.host, API_VERSION), apiKey: cfg.apiKey, tls: cfg.tls });
		log(`connecting to wss://${cfg.host}/api/${API_VERSION}`);
		return new Hub({
			client,
			mode: 'live',
			host: cfg.host,
			currentApiVersion: async () => (await fetchApiVersions(cfg.host, cfg.tls)).current,
			log
		});
	} catch (err) {
		const message = (err as Error).message;
		consoleLogger.warn(message);
		return new Hub({ client: null, mode: 'unconfigured', host: TRUENAS_HOST ?? null, configError: message, log });
	}
}

const KEY = Symbol.for('remora.hub');
type Global = typeof globalThis & { [KEY]?: Promise<Hub> };

export function getHub(): Promise<Hub> {
	const g = globalThis as Global;
	g[KEY] ??= createHub().then((hub) => {
		hub.start();
		return hub;
	});
	return g[KEY];
}

/** Stops the hub so a dev-server reload starts a fresh connection with the new code. */
export async function disposeHub(): Promise<void> {
	const g = globalThis as Global;
	const hub = g[KEY];
	delete g[KEY];
	await (await hub)?.stop();
}
