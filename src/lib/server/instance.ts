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
	REMORA_CONSOLE_FILE,
	REMORA_SERVERS_FILE,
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
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { API_VERSION } from '../api/generated/index.ts';
import { PRIMARY_ID, type ServerInfo } from '../servers.ts';
import { audit, auditStatus, closeAuditLog, openAuditLog } from './audit.ts';
import { ConsoleSessions } from './vm-console.ts';
import { ConsolePasswords } from './console-passwords.ts';
import { currentServerId } from './context.ts';
import { ServersStore, type StoredServer } from './servers-store.ts';
import { parseExpiryDate } from '../secret.ts';
import { parseAuthConfig } from './auth/config.ts';
import { AuthService } from './auth/service.ts';
import { FileOps } from './file-ops.ts';
import { SettingsStore } from './settings.ts';
import { sendMail } from './notify-mail.ts';
import { NotifyStore, type NotifyState } from './notify-store.ts';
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
import { mainFirst, planSync } from './registry-plan.ts';
import { Writer } from './writer.ts';

const log = (m: string) => consoleLogger.info(m);

export interface Services {
	/** The server's id: `primary` for the one from the environment. */
	id: string;
	hub: Hub;
	writer: Writer;
}

/** A request asked for a server that is not (or no longer) in the list. */
export class UnknownServer extends Error {
	override name = 'UnknownServer';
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

/** Where a server's space history is kept: the primary's in the configured file, the others' beside it. */
function spaceFileFor(id: string): string | undefined {
	if (!REMORA_SPACE_FILE) return undefined;
	return id === PRIMARY_ID ? REMORA_SPACE_FILE : join(dirname(REMORA_SPACE_FILE), `space-${id}.jsonl`);
}

/** Connects to one TrueNAS server: a read connection, and a write connection when there is a write key and sign-in works. */
function startLive(id: string, cfg: ReturnType<typeof parseConfig>, writeKey: string | undefined | null, auth: AuthService, spaceHistory: SpaceHistory): Services {
	const tag = id === PRIMARY_ID ? '' : `[${id}] `;
	const url = apiUrl(cfg.host, API_VERSION);
	const client = new TrueNASConnection({ url, apiKey: cfg.apiKey, tls: cfg.tls, ...(tag ? { logger: { ...consoleLogger, info: (m) => consoleLogger.info(`${tag}${m}`), warn: (m) => consoleLogger.warn(`${tag}${m}`), error: (m) => consoleLogger.error(`${tag}${m}`) } } : {}) });
	log(`${tag}connecting to wss://${cfg.host}/api/${API_VERSION}`);

	// The write connection only exists with a write key AND working sign-in.
	let writeClient: TrueNASConnection | null = null;
	let reason: string | undefined;
	if (!writeKey) reason = id === PRIMARY_ID && deploymentHasServer() ? 'No write key is configured (TRUENAS_WRITE_API_KEY), so Remora is read-only.' : 'No write key is set for this server, so Remora is read-only here.';
	else if (!auth.writesPossible) reason = 'Changes need sign-in, which is not configured.';
	else {
		writeClient = new TrueNASConnection({
			url,
			apiKey: writeKey,
			tls: cfg.tls,
			isMethodAllowed: isWriteMethod,
			allowlistName: 'write',
			logger: { ...consoleLogger, info: (m) => consoleLogger.info(`${tag}write connection: ${m}`) }
		});
	}
	const writer = new Writer({ client: writeClient, authConfigured: auth.writesPossible, ...(reason ? { reason } : {}), ...(id === PRIMARY_ID ? {} : { server: id }) });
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
	return { id, hub, writer };
}

/**
 * Whether the deployment itself names a server (TRUENAS_HOST, or recorded fixtures). When it does not, the main server is the one added on the
 * Servers page under the id `primary`; until then the main place holds a placeholder that says so.
 */
export function deploymentHasServer(): boolean {
	return Boolean(TRUENAS_HOST?.trim()) || Boolean(REMORA_FIXTURES);
}

/** The server from the environment (TRUENAS_HOST and the keys beside it), or recorded fixtures, or nothing when it is not configured. */
async function createPrimary(auth: AuthService): Promise<Services> {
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
		return { id: PRIMARY_ID, hub, writer };
	}
	try {
		const cfg = parseConfig({ TRUENAS_HOST, TRUENAS_API_KEY, TRUENAS_TLS_FINGERPRINT, TRUENAS_TLS_INSECURE });
		if (cfg.tls.insecure) consoleLogger.warn('TLS certificate verification is OFF (TRUENAS_TLS_INSECURE)');
		return startLive(PRIMARY_ID, cfg, TRUENAS_WRITE_API_KEY, auth, spaceHistory);
	} catch (err) {
		const message = (err as Error).message;
		consoleLogger.warn(message);
		const writer = new Writer({ client: null, authConfigured: auth.writesPossible, reason: message });
		const hub = new Hub({ client: null, mode: 'unconfigured', host: TRUENAS_HOST ?? null, configError: message, log });
		return { id: PRIMARY_ID, hub, writer };
	}
}

/** A server added on the Servers page. A bad setting does not stop the others: it shows up as that server's connection problem. */
async function createExtra(spec: StoredServer, auth: AuthService): Promise<Services> {
	const spaceHistory = await SpaceHistory.open(spaceFileFor(spec.id), log);
	try {
		const cfg = parseConfig({ TRUENAS_HOST: spec.host, TRUENAS_API_KEY: spec.readKey, TRUENAS_TLS_FINGERPRINT: spec.fingerprint || undefined });
		return startLive(spec.id, cfg, spec.writeKey, auth, spaceHistory);
	} catch (err) {
		const message = (err as Error).message;
		consoleLogger.warn(`[${spec.id}] ${message}`);
		const writer = new Writer({ client: null, authConfigured: auth.writesPossible, reason: message, ...(spec.id === PRIMARY_ID ? {} : { server: spec.id }) });
		const hub = new Hub({ client: null, mode: 'unconfigured', host: spec.host, configError: message, log });
		return { id: spec.id, hub, writer };
	}
}

/** Everything that exists once per process: sign-in, the list of servers and the services of each. */
interface Registry {
	auth: AuthService;
	store: ServersStore | null;
	/** The primary first, then the added servers in the order they were added. */
	entries: Map<string, { stored: StoredServer | null; services: Promise<Services> }>;
	/** Called after the set of servers changed (the notification watchers follow it). */
	listeners: Array<() => Promise<void>>;
	syncing: Promise<unknown>;
}

const KEY = Symbol.for('remora.registry');
const AUTH_KEY = Symbol.for('remora.auth');
const FILES_KEY = Symbol.for('remora.files');
const SETTINGS_KEY = Symbol.for('remora.settings');
const NOTIFY_KEY = Symbol.for('remora.notify');
type Global = typeof globalThis & { [KEY]?: Promise<Registry>; [AUTH_KEY]?: AuthService; [FILES_KEY]?: Map<string, Promise<FileOps | null>>; [SETTINGS_KEY]?: Map<string, Promise<SettingsStore | null>>; [NOTIFY_KEY]?: Promise<NotifyHandle | null> };

async function stopServices(services: Promise<Services>): Promise<void> {
	const s = await services;
	await Promise.all([s.hub.stop(), s.writer.stop()]);
}

/** Brings the connections in line with the servers file: new ones connect, removed ones stop, a changed one reconnects. */
function syncServers(reg: Registry): Promise<void> {
	const run = reg.syncing.then(async () => {
		const wanted = reg.store?.list() ?? [];
		const plan = planSync(reg.entries, wanted, !deploymentHasServer());
		// a server that is replaced (changed, or the placeholder giving way) stays in the list while the old connection stops, so a request in that
		// moment still finds a server; one that is only removed leaves at once
		const replaced = new Set([...plan.add.map((w) => w.id), ...(plan.placeholder ? [PRIMARY_ID] : [])]);
		for (const d of plan.drop) {
			const entry = reg.entries.get(d.id)!;
			if (!replaced.has(d.id)) reg.entries.delete(d.id);
			log(`server ${d.id}: ${d.reason === 'changed' ? 'changed, reconnecting' : d.reason === 'main' ? 'added as the main server' : 'removed'}`);
			await stopServices(entry.services).catch(() => {});
		}
		for (const w of plan.add) {
			reg.entries.set(w.id, {
				stored: w,
				services: createExtra(w, reg.auth).then((s) => {
					s.hub.start();
					return s;
				})
			});
		}
		// the main server was removed: its place holds the placeholder again
		if (plan.placeholder) {
			reg.entries.set(PRIMARY_ID, {
				stored: null,
				services: createPrimary(reg.auth).then((s) => {
					s.hub.start();
					return s;
				})
			});
		}
		// the main server is always first
		const order = mainFirst([...reg.entries.keys()]);
		const copy = new Map(reg.entries);
		reg.entries.clear();
		for (const id of order) reg.entries.set(id, copy.get(id)!);
		for (const l of reg.listeners) await l().catch((err) => consoleLogger.error(`servers: ${(err as Error).message}`));
	});
	reg.syncing = run.catch(() => {});
	return run;
}

function getRegistry(): Promise<Registry> {
	const g = globalThis as Global;
	g[KEY] ??= (async () => {
		const auth = getAuth();
		setUpAudit();
		const primary = await createPrimary(auth);
		primary.hub.start();
		let store: ServersStore | null = null;
		if (REMORA_SERVERS_FILE) {
			store = await ServersStore.open(REMORA_SERVERS_FILE, (m) => consoleLogger.error(m));
			log(`servers: ${REMORA_SERVERS_FILE} (${store.list().length} added)`);
				if (deploymentHasServer() && store.list().some((x) => x.id === PRIMARY_ID)) consoleLogger.warn('servers file: the server with the id "primary" is ignored because TRUENAS_HOST names the main server.');
		}
		const reg: Registry = { auth, store, entries: new Map([[PRIMARY_ID, { stored: null, services: Promise.resolve(primary) }]]), listeners: [], syncing: Promise.resolve() };
		await syncServers(reg);
		store?.onChange(() => void syncServers(reg));
		// the watchers need the services, so they start after them; nothing waits for them
		queueMicrotask(() => void getNotify());
		return reg;
	})();
	return g[KEY];
}

/** The services of the server the current request is for (the primary outside a request). */
export function getServices(): Promise<Services> {
	return getServicesFor(currentServerId());
}

export async function getServicesFor(id: string): Promise<Services> {
	const entry = (await getRegistry()).entries.get(id);
	if (!entry) throw new UnknownServer(`There is no server "${id}".`);
	return entry.services;
}

/** Resolves when the connections match the servers file (after a change was saved they are brought in line in the background). */
export async function serversSettled(): Promise<void> {
	await (await getRegistry()).syncing;
}

/** Whether a server with this id exists right now. */
export async function hasServer(id: string): Promise<boolean> {
	return (await getRegistry()).entries.has(id);
}

/** The added servers' file, or null when REMORA_SERVERS_FILE is not set (then only the primary exists). */
export async function getServersStore(): Promise<ServersStore | null> {
	return (await getRegistry()).store;
}

/** The host of the server from the environment, so an added server can't be the same box. */
export function primaryHost(): string | null {
	return TRUENAS_HOST ?? null;
}

/** Where to reach a server and how to check its certificate (for the administrator login of the power controls); null when it is not known. */
export async function connectionTarget(id: string): Promise<{ host: string; fingerprint: string } | null> {
	const entry = (await getRegistry()).entries.get(id);
	if (entry?.stored) return { host: entry.stored.host, fingerprint: entry.stored.fingerprint };
	if (id === PRIMARY_ID) return TRUENAS_HOST && !REMORA_FIXTURES ? { host: TRUENAS_HOST, fingerprint: TRUENAS_TLS_FINGERPRINT ?? '' } : null;
	return null;
}

/** Every server, the primary first: what the switcher and the fleet page list. */
export async function listServers(): Promise<ServerInfo[]> {
	const reg = await getRegistry();
	const out: ServerInfo[] = [];
	for (const [id, entry] of reg.entries) {
		const services = await entry.services;
		out.push(
			entry.stored
				? { id, name: entry.stored.name, host: entry.stored.host, primary: id === PRIMARY_ID, fromDeployment: false }
				: { id, name: services.hub.snapshot().system?.hostname ?? TRUENAS_HOST ?? 'TrueNAS', host: TRUENAS_HOST ?? '', primary: true, fromDeployment: true }
		);
	}
	return out;
}

/** Every server's services, the primary first. */
export async function allServices(): Promise<Services[]> {
	const reg = await getRegistry();
	return Promise.all([...reg.entries.values()].map((e) => e.services));
}

/** The email notification settings and the watchers that use them (one per server, all sharing the settings). */
export interface NotifyHandle {
	store: NotifyStore;
	/** The watcher of the server the current request is for. */
	readonly notifier: Notifier;
	notifierFor(id: string): Notifier | undefined;
}

function makeNotifier(services: Services, state: NotifyState): Notifier {
	const { hub, id } = services;
	return new Notifier({
		store: state,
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
			bootPool: async () => {
				const p = await hub.bootPoolCached();
				return p ? { name: p.name, status: p.status, healthy: p.healthy && !p.warning } : null;
			},
			quotas: () => hub.quotaRows(),
			backups: () => hub.backupProblems(),
			network: async () => {
				const n = await hub.networkCached();
				// a part that could not be read must not look like "nothing is wrong"
				return n.problems.length ? null : { interfaces: n.interfaces, certificates: n.certificates };
			},
			// the sign-in secret is Remora's own, not a server's: one watcher reports it
			secretExpiresAt: () => (id === PRIMARY_ID ? secretExpiresAt() : null),
			summary: (now) => hub.summary(now)
		},
		send: sendMail
	});
}

/** The notifier, or null when REMORA_NOTIFY_FILE is not set. Started with the services. */
export function getNotify(): Promise<NotifyHandle | null> {
	const g = globalThis as Global;
	g[NOTIFY_KEY] ??= (async () => {
		if (!REMORA_NOTIFY_FILE) return null;
		try {
			const store = await NotifyStore.open(REMORA_NOTIFY_FILE, log);
			const reg = await getRegistry();
			const notifiers = new Map<string, Notifier>();
			// which services each watcher was made for: a server that was changed or replaced has new ones, and the old watcher would look at a stopped hub
			const watching = new Map<string, Services>();
			const handle: NotifyHandle = {
				store,
				get notifier(): Notifier {
					const n = notifiers.get(currentServerId());
					if (!n) throw new UnknownServer(`There is no server "${currentServerId()}".`);
					return n;
				},
				notifierFor: (id) => notifiers.get(id)
			};
			// one watcher for each server that exists; a new server's first check only records what is wrong
			const follow = async (): Promise<void> => {
				for (const [id, entry] of reg.entries) {
					const services = await entry.services;
					if (notifiers.has(id) && watching.get(id) === services) continue;
					notifiers.get(id)?.stop();
					const n = makeNotifier(services, store.forServer(id));
					notifiers.set(id, n);
					watching.set(id, services);
					n.start();
				}
				for (const [id, n] of [...notifiers]) {
					if (reg.entries.has(id)) continue;
					n.stop();
					notifiers.delete(id);
					watching.delete(id);
					await store.forget(id);
				}
			};
			await follow();
			reg.listeners.push(follow);
			log(`email notifications: settings in ${store.file} (${store.config.enabled ? 'on' : 'off'})`);
			return handle;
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

/** Where a server's writable list is kept: the primary's in REMORA_SETTINGS_FILE, the others' beside it (`settings-<id>.json`). */
function settingsFileFor(id: string): string | null {
	if (!REMORA_SETTINGS_FILE) return null;
	return id === PRIMARY_ID ? REMORA_SETTINGS_FILE : join(dirname(REMORA_SETTINGS_FILE), `settings-${id}.json`);
}

/**
 * The writable-datasets list of the server the current request is for, or null when REMORA_SETTINGS_FILE is not set: then the mounts
 * alone decide what the Files page may change. Each server has its own list (a dataset name means something different on each).
 */
export function getSettings(): Promise<SettingsStore | null> {
	const id = currentServerId();
	const g = globalThis as Global;
	const all = (g[SETTINGS_KEY] ??= new Map<string, Promise<SettingsStore | null>>());
	let one = all.get(id);
	if (!one) {
		one = (async () => {
			const file = settingsFileFor(id);
			if (!file) return null;
			try {
				// the first-start seed is for the primary server only: it names file03's datasets
				return await SettingsStore.open(file, id === PRIMARY_ID ? REMORA_FILES_WRITABLE_SEED : undefined, log, id === PRIMARY_ID ? undefined : id);
			} catch (err) {
				consoleLogger.error(`settings file ${file}: ${(err as Error).message}. Nothing will be writable on the Files page${id === PRIMARY_ID ? '' : ` of ${id}`}.`);
				return null;
			}
		})();
		all.set(id, one);
	}
	return one;
}

/**
 * The folder of NFS mounts the Files page works on for a server. The primary's is REMORA_FILES_ROOT; another server's is the same path
 * with `-<id>` added (`/files` and `/files-file02`): the pod can't mount NFS itself, so each server's pools are mounted there as volumes
 * of the deployment, exactly as the primary's are. Null when REMORA_FILES_ROOT is not set at all.
 */
export function filesRootFor(id: string): string | null {
	if (!REMORA_FILES_ROOT) return null;
	return id === PRIMARY_ID ? REMORA_FILES_ROOT : `${REMORA_FILES_ROOT.replace(/[\\/]+$/, '')}-${id}`;
}

/** Whether the file browser is set up at all (REMORA_FILES_ROOT): it then exists for every server, whether or not that server's datasets are mounted yet. */
export function filesConfigured(): boolean {
	return !!REMORA_FILES_ROOT;
}

/**
 * The file operations for the server the current request is for, or null when REMORA_FILES_ROOT is not set or the folder for this server is
 * not there (a server's datasets have to be mounted in the pod first). Each server has its own store, writable list and audit stamp.
 */
export function getFiles(): Promise<FileOps | null> {
	const id = currentServerId();
	const g = globalThis as Global;
	const all = (g[FILES_KEY] ??= new Map<string, Promise<FileOps | null>>());
	let one = all.get(id);
	if (!one) {
		one = (async () => {
			const root = filesRootFor(id);
			if (!root) return null;
			// a server whose pools are not mounted yet has no folder: that is not an error, the Files page says what to add
			if (id !== PRIMARY_ID && !existsSync(root)) return null;
			try {
				const mountsOnly = ['1', 'true', 'yes'].includes((REMORA_FILES_MOUNTS_ONLY ?? '').toLowerCase());
				const settings = await getSettings();
				// With a settings file the list decides; a settings file that is set but unusable means nothing is writable.
				const settingsWanted = !!REMORA_SETTINGS_FILE;
				let store: FileStore | undefined;
				store = await FileStore.open(root, {
					mountsOnly,
					...(settingsWanted
						? { writePolicy: async (rel: string) => (settings ? checkWritable(settings.writable, rel, (r) => store!.isMountPoint(r)) : 'Nothing is writable: the settings file could not be opened.') }
						: {})
				});
				log(`${id === PRIMARY_ID ? '' : `[${id}] `}files root: ${store.root}${mountsOnly ? ' (writes only inside mounted datasets)' : ''}${settingsWanted ? ' (writes only to datasets on the writable list)' : ''}`);
				return new FileOps(store, id === PRIMARY_ID ? undefined : id);
			} catch (err) {
				consoleLogger.error(`files root ${root}: ${(err as Error).message}. The Files page is off${id === PRIMARY_ID ? '' : ` for ${id}`}.`);
				return null;
			}
		})();
		all.set(id, one);
	}
	return one;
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
	const registry = g[KEY];
	const notify = g[NOTIFY_KEY];
	delete g[KEY];
	delete g[AUTH_KEY];
	delete g[FILES_KEY];
	delete g[NOTIFY_KEY];
	const handle = await notify;
	if (handle) for (const id of ['primary', ...((await registry)?.entries.keys() ?? [])]) handle.notifierFor(id)?.stop();
	const reg = await registry;
	if (reg) await Promise.all([...reg.entries.values()].map((e) => stopServices(e.services).catch(() => {})));
	closeAuditLog();
}

const CONSOLE_PASSWORDS_KEY = Symbol.for('remora.consolePasswords');

/** Where the saved console passwords live: REMORA_CONSOLE_FILE, else beside the servers file or the notification file, else nowhere. */
function consolePasswordsFile(): string | null {
	if (REMORA_CONSOLE_FILE) return REMORA_CONSOLE_FILE;
	const beside = REMORA_SERVERS_FILE || REMORA_NOTIFY_FILE;
	return beside ? join(dirname(resolve(beside)), 'console-passwords.json') : null;
}

/** The saved console passwords, or null when there is no place to keep them. */
export function getConsolePasswords(): Promise<ConsolePasswords | null> {
	const g = globalThis as typeof globalThis & { [CONSOLE_PASSWORDS_KEY]?: Promise<ConsolePasswords | null> };
	g[CONSOLE_PASSWORDS_KEY] ??= (async () => {
		const file = consolePasswordsFile();
		if (!file) return null;
		return ConsolePasswords.open(file, (m) => consoleLogger.error(m));
	})();
	return g[CONSOLE_PASSWORDS_KEY];
}

const CONSOLES_KEY = Symbol.for('remora.consoles');

/**
 * The open virtual-console sessions (one set for the whole process, kept across hot reloads). Opening and closing are audited here; the opening entry
 * is written by the route first (`requested`), so a console is never opened when the audit log can't be written.
 */
export function getConsoles(): ConsoleSessions {
	const g = globalThis as typeof globalThis & { [CONSOLES_KEY]?: ConsoleSessions };
	g[CONSOLES_KEY] ??= new ConsoleSessions((event, info, detail) => {
		const kib = (n: number | undefined) => ((n ?? 0) < 1024 ? `${n ?? 0} bytes` : `${Math.round((n ?? 0) / 1024)} KiB`);
		audit({
			user: info.actor,
			method: 'remora.console',
			action: event === 'open' ? 'open console' : 'close console',
			target:
				event === 'open'
					? `open the console of virtual machine ${info.vmName}${info.preview ? ' for a preview picture (watch only)' : ''}${info.savedPassword ? ' (with its saved password)' : ''}`
					: `close the console of virtual machine ${info.vmName}${info.preview ? ' (preview picture)' : ''} (${detail.reason ?? 'closed'}; ${kib(detail.down)} from the display, ${kib(detail.up)} to it)`,
			outcome: 'ok',
			...(info.server === PRIMARY_ID ? {} : { server: info.server })
		});
	});
	return g[CONSOLES_KEY];
}
