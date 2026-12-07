/**
 * The process-wide services, created from the environment on first use: the hub (reads,
 * live state), the writer (changes, through a separate connection) and sign-in.
 */
import {
	OIDC_CLIENT_ID,
	OIDC_CLIENT_SECRET,
	OIDC_CLIENT_SECRET_EXPIRES,
	OIDC_ISSUER,
	REMORA_ADMIN_GROUP,
	REMORA_AUDIT_FILE,
	REMORA_DEV_USER,
	REMORA_FILES_EXPORT_HOSTS,
	REMORA_FILES_MOUNTS_ONLY,
	REMORA_FILES_ROOT,
	REMORA_FILES_WRITABLE_SEED,
	REMORA_NOTIFY_FILE,
	REMORA_SETTINGS_FILE,
	REMORA_SPACE_FILE,
	REMORA_FIXTURES,
	SESSION_SECRET,
	TRUENAS_API_KEY,
	TRUENAS_HOST,
	TRUENAS_TLS_FINGERPRINT,
	TRUENAS_TLS_INSECURE,
	TRUENAS_WRITE_API_KEY
} from '$app/env/private';
import { dev } from '$app/env';
import { resolve } from 'node:path';
import { API_VERSION } from '../api/generated/index.ts';
import { auditStatus, closeAuditLog, openAuditLog } from './audit.ts';
import { parseExpiryDate } from '../secret.ts';
import { parseAuthConfig } from './auth/config.ts';
import { AuthService } from './auth/service.ts';
import { FileOps } from './file-ops.ts';
import { SettingsStore } from './settings.ts';
import { sendMail } from './notify-mail.ts';
import { NotifyStore } from './notify-store.ts';
import { Notifier } from './notifier.ts';
import { SpaceHistory } from './space-history.ts';
import { checkWritable } from '../writable.ts';
import { FileStore } from './files.ts';
import { Hub } from './hub.ts';
import { isWriteMethod } from './truenas/allowlist.ts';
import { fetchApiVersions } from './truenas/apiversions.ts';
import { apiUrl, parseConfig } from './truenas/config.ts';
import { consoleLogger, TrueNASConnection } from './truenas/connection.ts';
import { FixtureClient, loadFixtures } from './truenas/fixtures.ts';
import { Writer } from './writer.ts';

const log = (m: string) => consoleLogger.info(m);

export interface Services {
	hub: Hub;
	writer: Writer;
}

function createAuth(): AuthService {
	const config = parseAuthConfig({ OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, REMORA_ADMIN_GROUP, SESSION_SECRET });
	if (config.mode === 'broken') consoleLogger.error(`sign-in: ${config.problem} Every page requires sign-in until this is fixed.`);
	if (config.mode === 'off') consoleLogger.warn('sign-in is not configured: Remora is read-only and anyone who can reach it can see it');
	let devUser = null;
	if (dev && REMORA_DEV_USER) {
		consoleLogger.warn(`dev server: acting as "${REMORA_DEV_USER}", an admin, without sign-in`);
		devUser = { id: 'dev-user', name: REMORA_DEV_USER, username: 'dev@localhost', isAdmin: true };
	}
	return new AuthService(config, devUser);
}

function setUpAudit(): void {
	if (!REMORA_AUDIT_FILE) {
		log('audit log: stdout only (set REMORA_AUDIT_FILE to keep it across restarts)');
		return;
	}
	openAuditLog(resolve(REMORA_AUDIT_FILE));
	const status = auditStatus();
	if (status.error) consoleLogger.error(`audit log: cannot write ${status.path}: ${status.error}. Changes are refused until it can be written.`);
	else log(`audit log: ${status.path}`);
}

async function createServices(auth: AuthService): Promise<Services> {
	setUpAudit();
	const spaceHistory = await SpaceHistory.open(REMORA_SPACE_FILE, log);
	if (REMORA_SPACE_FILE) log(`space history: ${REMORA_SPACE_FILE} (${spaceHistory.samples().length} samples)`);
	if (REMORA_FIXTURES) {
		const dir = resolve(REMORA_FIXTURES);
		const fixtures = await loadFixtures(dir);
		log(`serving fixtures from ${dir} (recorded ${fixtures.meta.recordedAt} from TrueNAS ${fixtures.meta.boxVersion})`);
		const writer = new Writer({ client: null, authConfigured: auth.writesPossible, reason: 'Recorded fixtures are read-only.' });
		const hub = new Hub({
			client: new FixtureClient(fixtures),
			mode: 'fixtures',
			host: `fixtures (${fixtures.meta.apiVersion})`,
			writeAvailability: () => writer.availability(),
			spaceHistory,
			log
		});
		return { hub, writer };
	}
	try {
		const cfg = parseConfig({ TRUENAS_HOST, TRUENAS_API_KEY, TRUENAS_TLS_FINGERPRINT, TRUENAS_TLS_INSECURE });
		if (cfg.tls.insecure) consoleLogger.warn('TLS certificate verification is OFF (TRUENAS_TLS_INSECURE)');
		const url = apiUrl(cfg.host, API_VERSION);
		const client = new TrueNASConnection({ url, apiKey: cfg.apiKey, tls: cfg.tls });
		log(`connecting to wss://${cfg.host}/api/${API_VERSION}`);

		// The write connection only exists with a write key AND working sign-in.
		let writeClient: TrueNASConnection | null = null;
		let reason: string | undefined;
		if (!TRUENAS_WRITE_API_KEY) reason = 'No write key is configured (TRUENAS_WRITE_API_KEY), so Remora is read-only.';
		else if (!auth.writesPossible) reason = 'Changes need sign-in, which is not configured.';
		else {
			writeClient = new TrueNASConnection({
				url,
				apiKey: TRUENAS_WRITE_API_KEY,
				tls: cfg.tls,
				isMethodAllowed: isWriteMethod,
				allowlistName: 'write',
				logger: { ...consoleLogger, info: (m) => consoleLogger.info(`write connection: ${m}`) }
			});
		}
		const writer = new Writer({ client: writeClient, authConfigured: auth.writesPossible, ...(reason ? { reason } : {}) });
		const hub = new Hub({
			client,
			mode: 'live',
			host: cfg.host,
			currentApiVersion: async () => (await fetchApiVersions(cfg.host, cfg.tls)).current,
			writeAvailability: () => writer.availability(),
			onJobUpdate: (job) => writer.observeJob(job),
			jobsClient: writeClient,
			spaceHistory,
			log
		});
		if (writeClient) {
			writeClient.on('state', () => hub.refreshStatus());
			writeClient.on('problem', () => hub.refreshStatus());
			writeClient.start();
		}
		return { hub, writer };
	} catch (err) {
		const message = (err as Error).message;
		consoleLogger.warn(message);
		const writer = new Writer({ client: null, authConfigured: auth.writesPossible, reason: message });
		const hub = new Hub({ client: null, mode: 'unconfigured', host: TRUENAS_HOST ?? null, configError: message, log });
		return { hub, writer };
	}
}

const KEY = Symbol.for('remora.services');
const AUTH_KEY = Symbol.for('remora.auth');
const FILES_KEY = Symbol.for('remora.files');
const SETTINGS_KEY = Symbol.for('remora.settings');
const NOTIFY_KEY = Symbol.for('remora.notify');
type Global = typeof globalThis & { [KEY]?: Promise<Services>; [AUTH_KEY]?: AuthService; [FILES_KEY]?: Promise<FileOps | null>; [SETTINGS_KEY]?: Promise<SettingsStore | null>; [NOTIFY_KEY]?: Promise<NotifyHandle | null> };

/** The email notification settings and the watcher that uses them. */
export interface NotifyHandle {
	store: NotifyStore;
	notifier: Notifier;
}

/** The notifier, or null when REMORA_NOTIFY_FILE is not set. Started with the services. */
export function getNotify(): Promise<NotifyHandle | null> {
	const g = globalThis as Global;
	g[NOTIFY_KEY] ??= (async () => {
		if (!REMORA_NOTIFY_FILE) return null;
		try {
			const store = await NotifyStore.open(REMORA_NOTIFY_FILE, log);
			const { hub } = await getServices();
			const notifier = new Notifier({
				store,
				log,
				sources: {
					ready: () => hub.connectionStatus().state === 'ready',
					host: () => hub.snapshot().system?.hostname ?? hub.connectionStatus().host ?? 'TrueNAS',
					pools: () => hub.snapshot().pools,
					alerts: () => hub.snapshot().alerts,
					services: () => hub.serviceRows(),
					forecasts: () => hub.forecasts(),
					apps: () => hub.snapshot().apps,
					snapshotTasks: () => hub.snapshot().snapshotTasks,
					disks: () => hub.diskFacts(),
					quotas: () => hub.quotaRows(),
					network: async () => {
						const n = await hub.networkCached();
						// a part that could not be read must not look like "nothing is wrong"
						return n.problems.length ? null : { interfaces: n.interfaces, certificates: n.certificates };
					},
					secretExpiresAt: () => secretExpiresAt(),
					summary: (now) => hub.summary(now)
				},
				send: sendMail
			});
			notifier.start();
			log(`email notifications: settings in ${store.file} (${store.config.enabled ? 'on' : 'off'})`);
			return { store, notifier };
		} catch (err) {
			consoleLogger.error(`notification settings ${REMORA_NOTIFY_FILE}: ${(err as Error).message}. Email notifications are off.`);
			return null;
		}
	})();
	return g[NOTIFY_KEY];
}

/** When the Entra client secret expires (epoch ms), if OIDC_CLIENT_SECRET_EXPIRES is set to a date. */
export function secretExpiresAt(): number | null {
	const at = parseExpiryDate(OIDC_CLIENT_SECRET_EXPIRES);
	if (at === null && OIDC_CLIENT_SECRET_EXPIRES?.trim()) {
		consoleLogger.warn(`OIDC_CLIENT_SECRET_EXPIRES is "${OIDC_CLIENT_SECRET_EXPIRES}", which is not a date like 2028-12-02; no expiry warning will be shown.`);
	}
	return at;
}

export function getAuth(): AuthService {
	const g = globalThis as Global;
	g[AUTH_KEY] ??= createAuth();
	return g[AUTH_KEY];
}

export function getServices(): Promise<Services> {
	const g = globalThis as Global;
	g[KEY] ??= createServices(getAuth()).then((services) => {
		services.hub.start();
		// the notifier needs the services, so it starts after them; nothing waits for it
		queueMicrotask(() => void getNotify());
		return services;
	});
	return g[KEY];
}

/**
 * Remora's settings (the writable-datasets list), or null when REMORA_SETTINGS_FILE is not set: then the mounts alone
 * decide what the Files page may change.
 */
export function getSettings(): Promise<SettingsStore | null> {
	const g = globalThis as Global;
	g[SETTINGS_KEY] ??= (async () => {
		if (!REMORA_SETTINGS_FILE) return null;
		try {
			return await SettingsStore.open(REMORA_SETTINGS_FILE, REMORA_FILES_WRITABLE_SEED, log);
		} catch (err) {
			consoleLogger.error(`settings file ${REMORA_SETTINGS_FILE}: ${(err as Error).message}. Nothing will be writable on the Files page.`);
			return null;
		}
	})();
	return g[SETTINGS_KEY];
}

/** The file operations, or null when REMORA_FILES_ROOT is not set (or can't be opened; the reason is in `filesProblem`). */
export function getFiles(): Promise<FileOps | null> {
	const g = globalThis as Global;
	g[FILES_KEY] ??= (async () => {
		if (!REMORA_FILES_ROOT) return null;
		try {
			const mountsOnly = ['1', 'true', 'yes'].includes((REMORA_FILES_MOUNTS_ONLY ?? '').toLowerCase());
			const settings = await getSettings();
			// With a settings file the list decides; a settings file that is set but unusable means nothing is writable.
			const settingsWanted = !!REMORA_SETTINGS_FILE;
			let store: FileStore | undefined;
			store = await FileStore.open(REMORA_FILES_ROOT, {
				mountsOnly,
				...(settingsWanted
					? { writePolicy: async (rel: string) => (settings ? checkWritable(settings.writable, rel, (r) => store!.isMountPoint(r)) : 'Nothing is writable: the settings file could not be opened.') }
					: {})
			});
			log(`files root: ${store.root}${mountsOnly ? ' (writes only inside mounted datasets)' : ''}${settingsWanted ? ' (writes only to datasets on the writable list)' : ''}`);
			return new FileOps(store);
		} catch (err) {
			consoleLogger.error(`files root ${REMORA_FILES_ROOT}: ${(err as Error).message}. The Files page is off.`);
			return null;
		}
	})();
	return g[FILES_KEY];
}

/** What a read-only export made from the dataset editor allows. */
export function getExportSettings(): { hosts: string } {
	return { hosts: REMORA_FILES_EXPORT_HOSTS ?? '' };
}

export async function getHub(): Promise<Hub> {
	return (await getServices()).hub;
}

export async function getWriter(): Promise<Writer> {
	return (await getServices()).writer;
}

/** Stops everything so a dev-server reload starts fresh connections with the new code. */
export async function disposeServices(): Promise<void> {
	const g = globalThis as Global;
	const services = g[KEY];
	delete g[KEY];
	delete g[AUTH_KEY];
	delete g[FILES_KEY];
	const s = await services;
	await Promise.all([s?.hub.stop(), s?.writer.stop()]);
	closeAuditLog();
}
