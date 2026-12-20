/**
 * Server-side live state. One TrueNAS connection is shared by every browser: the hub keeps
 * the latest pools, alerts, jobs and realtime stats in memory, updates them from push events,
 * and fans changes out to SSE listeners. A new browser gets the full state immediately.
 */
import { APP_FIELDS, JOB_FIELDS, SNAPSHOT_TASK_FIELDS, SYSTEM_FIELDS } from '../api/fields.ts';
import { normalizeAcl, type AclDoc } from '../acl.ts';
import { toEpochMs } from '../format.ts';
import { poolNames, toFreeDisks, type FreeDisks } from './pool-create.ts';
import type { EditablePool } from '../pool-edit.ts';
import { toUpdateTarget, type UpdateTarget } from './update-writes.ts';
import { API_TYPES_GENERATED, API_VERSION } from '../api/generated/index.ts';
import type {
	Alert,
	App,
	NfsShare,
	SmbShare,
	ConnectionStatus,
	DatasetPageResponse,
	Job,
	LinkState,
	LiveMessage,
	LiveSnapshot,
	Pool,
	RealtimeSample,
	SnapshotListResponse,
	SnapshotTask,
	SystemSummary
} from '../live.ts';
import { REALTIME_HISTORY } from '../live.ts';
import type { AccountQuotaRow, QuotaKind } from '../quota.ts';
import { toAccountQuotaRows } from './account-quota.ts';
import {
	alertsQuery,
	appsQuery,
	datasetCountQuery,
	datasetDescendantsQuery,
	datasetDetailQuery,
	datasetQuotasQuery,
	datasetPageQuery,
	datasetTotal,
	datasetSnapshotsQuery,
	disksQuery,
	diskIdentifierQuery,
	groupsQuery,
	LIVE_EVENTS,
	MAX_SNAPSHOTS_PER_DATASET,
	nfsSharesQuery,
	poolQuery,
	poolRootQuery,
	poolRootsAvailableQuery,
	poolEditQuery,
	updateVersionsQuery,
	poolIdQuery,
	poolScanQuery,
	poolUpgradeQuery,
	poolTopologyQuery,
	unusedDisksQuery,
	reportingDataQuery,
	reportingGraphsQuery,
	recentJobsQuery,
	smbSharesQuery,
	scrubTasksQuery,
	certificatesQuery,
	dnsAuthenticatorsQuery,
	interfacesQuery,
	networkSettingsQuery,
	appImagesQuery,
	ntpServersQuery,
	cloudsyncQuery,
	replicationQuery,
	sshConnectionsQuery,
	rsyncQuery,
	vmDevicesQuery,
	vmsQuery,
	vmDevicesOfQuery,
	vmDevicesRawQuery,
	vmBindChoicesQuery,
	vmNicChoicesQuery,
	vmPciChoicesQuery,
	vmUsbChoicesQuery,
	vmUsbControllerChoicesQuery,
	vmIommuQuery,
	appRegistriesQuery,
	staticRoutesQuery,
	iscsiAuthQuery,
	iscsiConfigQuery,
	iscsiDiskChoicesQuery,
	iscsiExtentsQuery,
	iscsiInitiatorsQuery,
	iscsiLinksQuery,
	iscsiListenChoicesQuery,
	iscsiPortalsQuery,
	iscsiSessionsQuery,
	iscsiTargetsQuery,
	nvmeAddressChoicesQuery,
	nvmeConfigQuery,
	nvmeHostLinksQuery,
	nvmeHostsQuery,
	nvmeNamespacesQuery,
	nvmePortLinksQuery,
	nvmePortsQuery,
	nvmeSessionsQuery,
	s3ConfigQuery,
	s3BucketsQuery,
	s3KeysQuery,
	s3AddressChoicesQuery,
	datasetsNamedQuery,
	nvmeSubsysQuery,
	servicesQuery,
	smbSessionsQuery,
	smbShareConnectionsQuery,
	serviceStateQuery,
	snapshotTasksQuery,
	quotaDatasetsQuery,
	spaceDatasetsQuery,
	taskDeleteRetentionQuery,
	taskRetentionQuery,
	upgradeSummaryQuery,
	usersQuery,
	zfsPoolsQuery,
	bootEnvironmentsQuery,
	bootStateQuery,
	nfsBindipQuery,
	nfsConfigQuery,
	smbBindipQuery,
	smbConfigQuery,
	smbShareAclQuery,
	sshBindifaceQuery,
	sshConfigQuery,
	snmpConfigQuery,
	upsConfigQuery,
	upsDriverChoicesQuery,
	upsPortChoicesQuery,
	type DatasetPage
} from './queries.ts';
import { summarizeRealtime } from './realtime.ts';
import { toServiceTarget, type ServiceTarget } from './service-writes.ts';
import { toCertificates, toNetwork } from './network.ts';
import { toIscsi, toIscsiService } from './iscsi.ts';
import { toNvme, toNvmeService } from './nvmeof.ts';
import { toS3, toS3Choices } from './s3.ts';
import type { S3Choices, S3Response } from '../s3.ts';
import type { NvmeChoices, NvmeResponse } from '../nvmeof.ts';
import { folderFilters, folderOptions, toBrowse } from './iscsi-browse.ts';
import { isoOptions, joinIsos, subfolderLimit, toIsoRead } from './iso-list.ts';
import type { IsoFile } from '../iso-folder.ts';
import type { BrowseResponse, IscsiChoices, IscsiResponse } from '../iscsi.ts';
import type { AppsSettingsResponse } from '../apps-settings.ts';
import type { SysSettingsResponse } from '../sys-settings.ts';
import type { SshConnectionRow } from '../replicate.ts';
import type { ReplicationResponse } from '../replication.ts';
import type { SyncTasksResponse } from '../sync-tasks.ts';
import { toSyncTasks } from './sync-tasks.ts';
import type { VmsResponse } from '../vms.ts';
import type { Passthrough } from '../vm-passthrough.ts';
import { toPassthrough } from './vm-passthrough.ts';
import { toReplication } from './replication.ts';
import { toDisplays, toVms } from './vms.ts';
import type { DisplayInfo } from '../vm-console.ts';
import { toSysSettings } from './sys-settings.ts';
import { toAppsSettings } from './apps-settings.ts';
import type { CertificateRow, NetworkResponse } from '../network.ts';
import { normalizeFingerprint } from '../cert-switch.ts';
import { changeOver, describeDays, forecast } from '../space.ts';
import { alertMessage } from '../format.ts';
import { levelAtLeast } from '../notify.ts';
import { taskState } from '../snapshots.ts';
import type { SummaryData, SummaryPool } from './summary.ts';
import type { ForecastLike } from './notifier.ts';
import { toServices, toSmbClients, toSystem } from './system.ts';
import type { ServiceRow, SmbClients, SystemResponse } from '../system.ts';
import { toScrubTarget, type ScrubTarget } from './scrub-writes.ts';
import { toUpgradeTarget, type UpgradeTarget } from './pool-upgrade.ts';
import { toDirectory } from './directory.ts';
import { toBootEnvironments } from './boot.ts';

import type { BootEnv, BootResponse } from '../boot.ts';
import { suggestHostname, type DirectoryInfo, type DirectoryResponse } from '../directory.ts';
import { SpaceHistory } from './space-history.ts';
import { toSample, toSpace } from './space.ts';
import type { SpaceResponse } from '../space.ts';
import type { DatasetDetail } from '../datasets.ts';
import { appsHolding } from '../app-mounts.ts';
import type { CatalogDetails, CatalogEntry } from '../catalog.ts';
import { CATALOG_FIELDS, toCatalogDetails, toCatalogEntries } from './catalog.ts';
import type { PathFacts } from './catalog-writes.ts';
import { toAccounts } from './accounts.ts';
import type { AccountsResponse } from '../accounts.ts';
import { toDatasetDetail } from './datasets.ts';
import { toBootPool, toDisks, toZfsPools } from './zfs.ts';
import { toAddresses, toNfsSettings, toSmbSettings } from './share-settings.ts';
import { toShareAcl, type ShareAclFacts } from './smb-acl.ts';
import { toShareOptions } from './smb-share-options.ts';
import { toNfsOptions, type NfsAccountFacts } from './nfs-share-options.ts';
import type { NfsOptionsFacts } from '../nfs-share-options.ts';
import type { ShareOptionsFacts } from '../smb-share-options.ts';
import { toInterfaces, toSshSettings } from './ssh-settings.ts';
import { toUpsChoices, toUpsSettings } from './ups-settings.ts';
import { toSnmpSettings } from './snmp-settings.ts';
import type { UpsSettingsResponse } from '../ups-settings.ts';
import type { SnmpSettingsResponse } from '../snmp-settings.ts';
import type { SshSettingsResponse } from '../ssh-settings.ts';
import type { ShareSettingsResponse } from '../share-settings.ts';
import { toQuotaRows } from './quotas.ts';
import { toScrubScheduleState, type ScrubScheduleState } from './scrub-schedule-writes.ts';
import { leaves } from '../zfs.ts';
import { backupProblems, type BackupProblem } from '../backups.ts';
import { hostFindings, type HostFinding } from '../host-findings.ts';
import { describeQuota, errorText, quotaLevel, tempLevel, type DiskFact, type QuotaRow } from '../watch.ts';
import { requestsFor, toReportingIndex, toReportResponse, type ReportingIndex } from './reporting.ts';
import type { Group, Range, ReportResponse } from '../reporting.ts';
import type { ZfsDisk } from '../zfs.ts';
import type { ZfsPool, ZfsResponse } from '../zfs.ts';
import { isDatasetName, toSnapshotRows } from './snapshots.ts';
import { rpc, type RpcClient } from './truenas/client.ts';
import type { CollectionUpdate } from './truenas/connection.ts';
import type { Glance } from '../glance.ts';
import { toGlance } from './glance.ts';
import { checkPin } from './truenas/version.ts';

export type Listener = (message: LiveMessage) => void;

export interface HubOptions {
	client: RpcClient | null;
	mode: 'live' | 'fixtures' | 'unconfigured';
	host: string | null;
	/** Shown in the UI when mode is "unconfigured". */
	configError?: string;
	/** Newest API version the box serves, to tell whether regenerating types would change anything. */
	currentApiVersion?: () => Promise<string>;
	/** Sees every job update, e.g. so the writer can audit how its jobs ended. */
	onJobUpdate?: (job: Job) => void;
	/**
	 * Where jobs come from. TrueNAS shows a non-admin user only its own jobs, so the read-only
	 * key sees none; the write connection sees Remora's own actions. Defaults to the main client.
	 */
	jobsClient?: RpcClient | null;
	/** Whether the writer can make changes right now. */
	writeAvailability?: () => { enabled: true } | { enabled: false; reason: string };
	/** Where the Space page's history is kept; without one it is kept in memory. */
	spaceHistory?: SpaceHistory;
	log?: (message: string) => void;
}

/** How often the hub checks whether a space sample is due (one is taken every `SAMPLE_GAP_MS`). */
const SPACE_CHECK_MS = 30 * 60_000;

/** Finished jobs stay in the tray this long. */
const FINISHED_JOB_TTL_MS = 10 * 60_000;
const MAX_JOBS = 50;
const DATASET_CACHE_TTL_MS = 10_000;
/** Snapshot lists change rarely and events invalidate them; this only bounds staleness if an event is missed. */
const SNAPSHOT_CACHE_TTL_MS = 60_000;

/** A dataset name that is malformed or not on one of the box's pools. */
export class UnknownDataset extends Error {}

export function isActiveJob(state: unknown): boolean {
	return state === 'RUNNING' || state === 'WAITING';
}

function project<T>(source: object, fields: readonly string[]): T {
	const record = source as Record<string, unknown>;
	return Object.fromEntries(fields.filter((f) => f in record).map((f) => [f, record[f]])) as T;
}

/** Calls `fn` at most once per `ms`, always delivering the latest call. */
function throttle(fn: () => void, ms: number): () => void {
	let timer: ReturnType<typeof setTimeout> | null = null;
	let last = 0;
	return () => {
		if (timer) return;
		const wait = Math.max(0, last + ms - Date.now());
		timer = setTimeout(() => {
			timer = null;
			last = Date.now();
			fn();
		}, wait);
	};
}

export class Hub {
	readonly #opts: HubOptions;
	readonly #listeners = new Set<Listener>();
	readonly #unsubscribes: Array<() => void> = [];
	#system: SystemSummary | null = null;
	#pinWarning: string | null = null;
	#pools: Pool[] = [];
	#smbShares: SmbShare[] = [];
	#nfsShares: NfsShare[] = [];
	#apps: App[] = [];
	#alerts: Alert[] = [];
	#jobs = new Map<number, Job & { seenAt: number }>();
	#realtime: RealtimeSample[] = [];
	#datasetsVersion = 0;
	#networkCache: { at: number; value: NetworkResponse } | null = null;
	#bootPoolCache: { at: number; value: ZfsPool | null } | null = null;
	#diskCache: { at: number; value: DiskFact[] | null } | null = null;
	#glanceCache: { at: number; value: Glance } | null = null;
	#quotaCache: { at: number; value: QuotaRow[] } | null = null;
	#backupCache: { at: number; value: BackupProblem[] | null } | null = null;
	#hostFindingsCache: { at: number; value: { findings: HostFinding[]; unread: string[] } } | null = null;
	#datasetCache = new Map<string, { at: number; value: Promise<DatasetPageResponse> }>();
	#snapshotTasks: SnapshotTask[] = [];
	#snapshotsVersion = 0;
	#snapshotCache = new Map<string, { at: number; value: Promise<SnapshotListResponse> }>();
	#changedSnapshotDatasets = new Set<string>();
	#started = false;
	readonly #space: SpaceHistory;
	#spaceTimer: ReturnType<typeof setInterval> | null = null;

	constructor(options: HubOptions) {
		this.#opts = options;
		this.#space = options.spaceHistory ?? SpaceHistory.memory();
	}

	get client(): RpcClient | null {
		return this.#opts.client;
	}

	start(): void {
		if (this.#started) return;
		this.#started = true;
		const client = this.#opts.client;
		if (!client) return;

		client.on('state', () => this.#broadcast({ type: 'connection', data: this.connectionStatus() }));
		client.on('problem', () => this.#broadcast({ type: 'connection', data: this.connectionStatus() }));
		client.on('ready', () => void this.#loadAll().then(() => this.#sampleSpace()));
		this.#spaceTimer = setInterval(() => void this.#sampleSpace(), SPACE_CHECK_MS);
		this.#spaceTimer.unref();

		const refreshPools = throttle(() => void this.#loadPools(), 1000);
		const refreshAlerts = throttle(() => void this.#loadAlerts(), 300);
		const refreshShares = throttle(() => void this.#loadShares(), 500);
		const refreshApps = throttle(() => void this.#loadApps(), 500);
		const refreshSnapshotTasks = throttle(() => void this.#loadSnapshotTasks(), 500);
		const emitSnapshotsChanged = throttle(() => this.#emitSnapshotsChanged(), 1000);
		const emitJobs = throttle(() => this.#broadcast({ type: 'jobs', data: this.#jobList() }), 250);
		const datasetsChanged = throttle(() => {
			this.#datasetsVersion++;
			this.#datasetCache.clear();
			this.#broadcast({ type: 'datasets-changed', data: this.#datasetsVersion });
		}, 1000);

		const handlers: Record<(typeof LIVE_EVENTS)[number], (u: CollectionUpdate) => void> = {
			// Alerts and pools are small: re-query instead of patching from partial events.
			'alert.list': refreshAlerts,
			'pool.query': refreshPools,
			// Shares and apps are re-queried too: app events carry the app's config, which never leaves the server.
			'sharing.smb.query': refreshShares,
			'sharing.nfs.query': refreshShares,
			'app.query': refreshApps,
			'pool.dataset.query': datasetsChanged,
			'pool.snapshottask.query': refreshSnapshotTasks,
			// The event names the snapshot (dataset@name); the list is re-read when someone looks.
			'pool.snapshot.query': (u) => {
				const name = String(u.id ?? (u.fields as { name?: unknown } | undefined)?.name ?? '');
				const dataset = name.split('@')[0];
				if (dataset) this.#changedSnapshotDatasets.add(dataset);
				emitSnapshotsChanged();
			},
			'core.get_jobs': (u) => {
				this.#applyJobUpdate(u);
				emitJobs();
			},
			'reporting.realtime': (u) => {
				const sample = summarizeRealtime(u.fields);
				this.#realtime.push(sample);
				if (this.#realtime.length > REALTIME_HISTORY) this.#realtime.shift();
				this.#broadcast({ type: 'realtime', data: sample });
			}
		};
		const jobs = this.#jobsClient();
		for (const event of LIVE_EVENTS) {
			const source = event === 'core.get_jobs' ? jobs : client;
			this.#unsubscribes.push(source.subscribe(event, handlers[event]));
		}
		if (jobs !== client) jobs.on('ready', () => void this.#loadJobs());
		client.start();
	}

	async stop(): Promise<void> {
		for (const off of this.#unsubscribes.splice(0)) off();
		if (this.#spaceTimer) clearInterval(this.#spaceTimer);
		await this.#opts.client?.stop();
	}

	/** Registers an SSE listener and returns a function that removes it. */
	listen(listener: Listener): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	/** Re-sends the connection status, e.g. when the write connection changes state. */
	refreshStatus(): void {
		this.#broadcast({ type: 'connection', data: this.connectionStatus() });
	}

	#writes(): { enabled: boolean; reason: string | null } {
		const a = this.#opts.writeAvailability?.() ?? { enabled: false as const, reason: 'Remora is read-only.' };
		return a.enabled ? { enabled: true, reason: null } : { enabled: false, reason: a.reason };
	}

	snapshot(): LiveSnapshot {
		return {
			connection: this.connectionStatus(),
			system: this.#system,
			pools: this.#pools,
			alerts: this.#alerts,
			jobs: this.#jobList(),
			realtime: this.#realtime,
			datasetsVersion: this.#datasetsVersion,
			smbShares: this.#smbShares,
			nfsShares: this.#nfsShares,
			apps: this.#apps,
			snapshotTasks: this.#snapshotTasks,
			snapshotsVersion: this.#snapshotsVersion
		};
	}

	connectionStatus(): ConnectionStatus {
		const { client, mode, host, configError } = this.#opts;
		const state: LinkState = mode === 'unconfigured' ? 'unconfigured' : mode === 'fixtures' ? 'fixtures' : (client?.state ?? 'idle');
		const lastError = client?.lastError ?? null;
		return {
			state,
			host,
			apiVersion: API_VERSION,
			typesGenerated: API_TYPES_GENERATED,
			error: configError ? { kind: 'config', message: configError, at: Date.now() } : lastError,
			pinWarning: this.#pinWarning,
			certificate: this.#opts.client?.certificate ?? null,
			writes: this.#writes()
		};
	}

	/** One page of the dataset table. Cached briefly and invalidated by dataset change events. */
	datasets(page: DatasetPage): Promise<DatasetPageResponse> {
		const client = this.#requireClient();
		const key = JSON.stringify([page.offset, page.limit, page.search ?? '']);
		const cached = this.#datasetCache.get(key);
		if (cached && Date.now() - cached.at < DATASET_CACHE_TTL_MS) return cached.value;
		const value = (async () => {
			const [rows, total] = await Promise.all([
				rpc(client, 'pool.dataset.query', datasetPageQuery(page)),
				rpc(client, 'pool.dataset.query', datasetCountQuery(page.search))
			]);
			return { total: datasetTotal(total), offset: page.offset, rows: rows as DatasetPageResponse['rows'] };
		})();
		this.#datasetCache.set(key, { at: Date.now(), value });
		value.catch(() => this.#datasetCache.delete(key));
		return value;
	}

	/**
	 * The snapshots of one dataset, newest first. Only datasets on the box's own pools are
	 * asked for (not boot-pool), by exact name.
	 */
	snapshots(dataset: string, options: { fresh?: boolean } = {}): Promise<SnapshotListResponse> {
		const client = this.#requireClient();
		try {
			this.assertDataset(dataset);
		} catch (err) {
			return Promise.reject(err);
		}
		const cached = this.#snapshotCache.get(dataset);
		if (!options.fresh && cached && Date.now() - cached.at < SNAPSHOT_CACHE_TTL_MS) return cached.value;
		const value = (async () => {
			const snapshots = toSnapshotRows(await rpc(client, 'pool.snapshot.query', datasetSnapshotsQuery(dataset)));
			return { dataset, snapshots, truncated: snapshots.length >= MAX_SNAPSHOTS_PER_DATASET };
		})();
		this.#snapshotCache.set(dataset, { at: Date.now(), value });
		value.catch(() => this.#snapshotCache.delete(dataset));
		return value;
	}

	/** Every user and group, read fresh (a person is looking at the page to see what is true now). No password hashes. */
	/**
	 * The ZFS page: pools with vdev trees, the scrub schedule, disks and the root dataset's settings, read fresh (one call
	 * each). A part that fails is reported in `problems` and the rest still shows; only the pool list itself is required.
	 */
	async zfs(): Promise<ZfsResponse> {
		const client = this.#requireClient();
		const problems: string[] = [];
		const optional = async <T>(what: string, call: Promise<T>): Promise<T | null> => {
			try {
				return await call;
			} catch (err) {
				problems.push(`${what}: ${(err as Error).message}`);
				return null;
			}
		};
		const pools = await rpc(client, 'pool.query', zfsPoolsQuery());
		const names = (Array.isArray(pools) ? pools : []).map((p) => String((p as { name?: unknown }).name ?? '')).filter(Boolean);
		const [scrubs, disks, temps, roots] = await Promise.all([
			optional('Scrub schedule', rpc(client, 'pool.scrub.query', scrubTasksQuery())),
			optional('Disks', rpc(client, 'disk.query', disksQuery())),
			optional('Disk temperatures', rpc(client, 'disk.temperatures', [])),
			Promise.all(names.map(async (n) => [n, await optional(`Settings of ${n}`, rpc(client, 'pool.dataset.query', poolRootQuery(n)))] as const))
		]);
		const rootByPool = new Map(roots.map(([n, rows]) => [n, Array.isArray(rows) ? rows[0] : undefined] as const));
		return { pools: toZfsPools({ pools, scrubs, disks: toDisks(disks, temps), roots: rootByPool }), problems, readAt: Date.now() };
	}

	/**
	 * The Space page: where each pool's space went and how fast it is filling. Reads every dataset's space figures fresh and
	 * records a sample when one is due, so visiting the page also feeds the history.
	 */
	async space(): Promise<SpaceResponse> {
		const client = this.#requireClient();
		const datasets = await rpc(client, 'pool.dataset.query', spaceDatasetsQuery());
		const pools = this.#pools;
		if (pools.length) await this.#space.record(toSample(pools, datasets));
		return toSpace({ pools, datasets, samples: this.#space.samples(), historyNote: this.#space.note });
	}

	/**
	 * The System page: services, update status, connected NFS clients. Read fresh; a part that fails is reported in `problems` and
	 * the rest still shows.
	 */
	async system(): Promise<SystemResponse> {
		const client = this.#requireClient();
		const problems: string[] = [];
		const optional = async <T>(what: string, call: Promise<T>): Promise<T | null> => {
			try {
				return await call;
			} catch (err) {
				problems.push(`${what}: ${(err as Error).message}`);
				return null;
			}
		};
		const [services, update, updateConfig, nfsClients, nfsClients4, nfsClients3] = await Promise.all([
			optional('Services', rpc(client, 'service.query', servicesQuery())),
			optional('Update status', rpc(client, 'update.status', [])),
			optional('Update settings', rpc(client, 'update.config', [])),
			optional('NFS client count', rpc(client, 'nfs.client_count', [])),
			optional('NFSv4 clients', rpc(client, 'nfs.get_nfs4_clients', [])),
			optional('NFSv3 clients', rpc(client, 'nfs.get_nfs3_clients', []))
		]);
		const on = (s: { enabled?: unknown }) => s.enabled !== false;
		return toSystem({
			version: typeof this.#system?.version === 'string' ? this.#system.version : null,
			services,
			update,
			updateConfig,
			nfsClients,
			nfsClients4,
			nfsClients3,
			enabledShares: { cifs: this.#smbShares.filter(on).length, nfs: this.#nfsShares.filter(on).length },
			problems
		});
	}

	/**
	 * Who is connected over SMB, read fresh. Only the sessions and their share connections are asked for. Accounts are left out unless
	 * `users` is true.
	 */
	async smbClients(users: boolean): Promise<SmbClients> {
		const client = this.#requireClient();
		try {
			const [sessions, connections] = await Promise.all([
				rpc(client, 'smb.status', smbSessionsQuery()),
				rpc(client, 'smb.status', smbShareConnectionsQuery())
			]);
			return { clients: toSmbClients(sessions, connections, users), problem: null, showsUsers: users };
		} catch (err) {
			return { clients: null, problem: (err as Error).message, showsUsers: users };
		}
	}

	/** Per pool, when the usable space runs out at the growth Remora has recorded (no TrueNAS call; from the history it keeps). */
	forecasts(now = Date.now()): ForecastLike[] {
		const samples = this.#space.samples();
		const last = samples[samples.length - 1];
		if (!last) return [];
		const out: ForecastLike[] = [];
		for (const name of Object.keys(last.pools)) {
			const points = samples.filter((s) => s.pools[name]).map((s) => ({ t: s.t, value: s.pools[name]![0] }));
			const total = last.pools[name]![1];
			const f = forecast(points, total, now);
			out.push({ pool: name, daysLeft: f.state === 'ok' ? f.daysLeft : null, perDay: f.perDay, left: Math.max(0, total - last.pools[name]![0]) });
		}
		return out;
	}

	/**
	 * Everything the weekly summary says, read now: the pools' growth from Remora's own record, alerts, failed tasks, services,
	 * certificates and ports, updates. A part that cannot be read is named in `problems` and left out.
	 */
	async summary(now = Date.now()): Promise<SummaryData> {
		const problems: string[] = [];
		const [system, network] = await Promise.all([
			this.system().catch((err: Error) => (problems.push(`System: ${err.message}`), null)),
			this.network().catch((err: Error) => (problems.push(`Network: ${err.message}`), null))
		]);
		for (const p of [...(system?.problems ?? []), ...(network?.problems ?? [])]) problems.push(p);
		const samples = this.#space.samples();
		const last = samples[samples.length - 1];
		const pools: SummaryPool[] = this.#pools
			.filter((p) => typeof p.name === 'string')
			.map((p) => {
				const name = p.name as string;
				const rec = last?.pools[name];
				const points = samples.filter((s) => s.pools[name]).map((s) => ({ t: s.t, value: s.pools[name]![0] }));
				const size = Number(p.size) || 0;
				return {
					name,
					usedFraction: size ? (Number(p.allocated) || 0) / size : null,
					left: typeof p.usable_left === 'number' ? p.usable_left : null,
					change7: rec ? changeOver(samples, (s) => s.pools[name]?.[0], rec[0], 7, now) : null,
					change30: rec ? changeOver(samples, (s) => s.pools[name]?.[0], rec[0], 30, now) : null,
					forecast: rec ? forecast(points, rec[1], now) : null
				};
			});
		const attention: string[] = [];
		for (const a of this.#alerts) {
			if (a.dismissed || !levelAtLeast(a.level, 'WARNING')) continue;
			attention.push(`TrueNAS alert (${String(a.level).toLowerCase()}): ${alertMessage(a)}`);
		}
		for (const t of this.#snapshotTasks) {
			const st = taskState(t.state);
			if (st.state === 'ERROR') attention.push(`The snapshot task for ${String(t.dataset)} failed${st.error ? `: ${st.error}` : ''}`);
		}
		for (const n of system?.notes ?? []) if (n.tone !== 'info') attention.push(n.text);
		for (const n of network?.notes ?? []) if (n.tone !== 'info') attention.push(n.text);
		for (const p of pools) {
			if (p.usedFraction !== null && p.usedFraction >= 0.8) attention.push(`Pool ${p.name} is ${Math.floor(p.usedFraction * 100)}% full`);
			if (p.forecast?.state === 'ok' && p.forecast.daysLeft !== null && p.forecast.daysLeft <= 60) attention.push(`Pool ${p.name} is forecast to be full in ${describeDays(p.forecast.daysLeft)}`);
		}
		for (const pool of this.#pools) if (typeof pool.status === 'string' && pool.status !== 'ONLINE') attention.push(`Pool ${String(pool.name)} is ${pool.status.toLowerCase()}`);
		const [disks, quotas, backups, host] = await Promise.all([this.diskFacts().catch(() => null), this.quotaRows().catch(() => null), this.backupProblems().catch(() => null), this.hostFindings().catch(() => null)]);
		if (host === null) problems.push('Boot pool and SMB checks: could not be read');
		for (const u of host?.unread ?? []) problems.push(u);
		for (const f of host?.findings ?? []) attention.push(f.text.replace(/\.$/, ''));
		if (disks === null) problems.push('Disks: could not be read');
		if (quotas === null) problems.push('Dataset quotas: could not be read');
		if (backups === null) problems.push('Backup tasks: could not be read');
		for (const b of backups ?? []) attention.push(b.title);
		for (const d of disks ?? []) {
			const level = tempLevel(d.type, d.temperature);
			if (level) attention.push(`Disk ${d.name} is at ${d.temperature} °C`);
			if (d.readErrors + d.writeErrors + d.checksumErrors > 0) attention.push(`Disk ${d.name} has errors: ${errorText(d)}`);
		}
		for (const q of quotas ?? []) if (quotaLevel(q)) attention.push(describeQuota(q).replace(/.$/, ''));
		return {
			host: this.#system?.hostname ?? this.#opts.host ?? 'TrueNAS',
			pools,
			attention,
			update: system?.update?.newVersion ?? null,
			apps: this.#apps.filter((a) => a.upgrade_available === true).map((a) => ({ name: String(a.name), to: typeof a.latest_version === 'string' ? a.latest_version : null })),
			nfsClients: system?.nfsClients ?? null,
			problems
		};
	}

	/**
	 * The Overview page's digest of the newer pages (services, updates, disks, quotas, certificates, pool growth). Cached 30 seconds, so
	 * several open tabs don't each make TrueNAS answer the System page's six calls; every part is optional and a failure is named in `problems`.
	 */
	async glance(now = Date.now()): Promise<Glance> {
		if (this.#glanceCache && now - this.#glanceCache.at < 30_000) return this.#glanceCache.value;
		const problems: string[] = [];
		const [system, network, disks, quotas, backups, host] = await Promise.all([
			this.system().catch((err: Error) => (problems.push(`System: ${err.message}`), null)),
			this.networkCached().catch((err: Error) => (problems.push(`Network: ${err.message}`), null)),
			this.diskFacts().catch(() => null),
			this.quotaRows().catch(() => null),
			this.backupProblems().catch(() => null),
			this.hostFindings().catch(() => null)
		]);
		if (host === null) problems.push('Boot pool and SMB checks: could not be read');
		for (const u of host?.unread ?? []) problems.push(u);
		for (const p of [...(system?.problems ?? []), ...(network?.problems ?? [])]) problems.push(p);
		if (disks === null) problems.push('Disks: could not be read');
		if (quotas === null) problems.push('Dataset quotas: could not be read');
		if (backups === null) problems.push('Backup tasks: could not be read');
		const samples = this.#space.samples();
		const last = samples[samples.length - 1];
		const pools = this.#pools
			.filter((p) => typeof p.name === 'string')
			.map((p) => {
				const name = p.name as string;
				const rec = last?.pools[name];
				const points = samples.filter((s) => s.pools[name]).map((s) => ({ t: s.t, value: s.pools[name]![0] }));
				return { name, change7: rec ? changeOver(samples, (s) => s.pools[name]?.[0], rec[0], 7, now) : null, forecast: rec ? forecast(points, rec[1], now) : null };
			});
		const value = toGlance({ system, network, disks, quotas, backups, host: host?.findings ?? [], pools, problems, now }, typeof this.#system?.version === 'string' ? this.#system.version : null);
		this.#glanceCache = { at: now, value };
		return value;
	}

	/**
	 * Disks with their temperature and error counts, for the notifier (cached five minutes: TrueNAS samples temperatures about that
	 * often). Null when part of the ZFS read failed, so an unreadable disk list is never taken for "nothing wrong".
	 */
	async diskFacts(maxAgeMs = 300_000): Promise<DiskFact[] | null> {
		const now = Date.now();
		if (this.#diskCache && now - this.#diskCache.at < maxAgeMs) return this.#diskCache.value;
		const [zfs, boot] = await Promise.all([this.zfs(), this.bootPoolCached()]);
		// the boot pool's disks count too; a boot pool that could not be read makes the whole answer unknown, never "fine"
		const value: DiskFact[] | null = zfs.problems.length || !boot
			? null
			: [...zfs.pools, boot].flatMap((p) =>
					leaves(p.groups.flatMap((g) => g.vdevs)).map((v) => ({
						pool: p.name,
						name: v.disk?.name ?? v.device ?? v.name,
						model: v.disk?.model ?? null,
						type: v.disk?.type ?? null,
						temperature: v.disk?.temperature ?? null,
						readErrors: v.readErrors,
						writeErrors: v.writeErrors,
						checksumErrors: v.checksumErrors
					}))
				);
		this.#diskCache = { at: now, value };
		return value;
	}

	/** Every quota and how full it is, for the notifier (cached five minutes). Throws when TrueNAS can't be read. */
	async quotaRows(maxAgeMs = 300_000): Promise<QuotaRow[]> {
		const now = Date.now();
		if (this.#quotaCache && now - this.#quotaCache.at < maxAgeMs) return this.#quotaCache.value;
		const value = toQuotaRows(await rpc(this.#requireClient(), 'pool.dataset.query', quotaDatasetsQuery()));
		this.#quotaCache = { at: now, value };
		return value;
	}

	/**
	 * What is wrong with the replication, cloud sync and rsync tasks, for the notifier, the weekly summary and the Overview (cached five minutes). Null when any part could not be read,
	 * so an unreadable task list is never taken for "nothing wrong".
	 */
	async backupProblems(maxAgeMs = 300_000): Promise<BackupProblem[] | null> {
		const now = Date.now();
		if (this.#backupCache && now - this.#backupCache.at < maxAgeMs) return this.#backupCache.value;
		const [replication, sync] = await Promise.all([this.replication(), this.syncTasks()]);
		const readable = replication.tasks !== null && sync.cloud !== null && sync.rsync !== null && !replication.problems.length && !sync.problems.length;
		const value = readable ? backupProblems(replication.tasks!, [...sync.cloud!, ...sync.rsync!], now) : null;
		this.#backupCache = { at: now, value };
		return value;
	}

	/**
	 * What deserves a look about the boot pool, the boot environments and the SMB settings (`lib/host-findings.ts`), for the Overview and the weekly summary (cached five minutes).
	 * A part that could not be read is named in `unread` and leaves no finding: an unreadable part is never taken for "fine".
	 */
	async hostFindings(maxAgeMs = 300_000): Promise<{ findings: HostFinding[]; unread: string[] }> {
		const now = Date.now();
		if (this.#hostFindingsCache && now - this.#hostFindingsCache.at < maxAgeMs) return this.#hostFindingsCache.value;
		const [bootPool, envs, smbRaw] = await Promise.all([
			this.bootPoolCached(),
			this.bootEnvironments(),
			rpc(this.#requireClient(), 'smb.config', smbConfigQuery()).catch(() => null)
		]);
		const smb = toSmbSettings(smbRaw);
		const unread: string[] = [];
		if (!bootPool) unread.push('Boot pool: could not be read');
		if (!envs) unread.push('Boot environments: could not be read');
		if (!smb) unread.push('SMB settings: could not be read');
		const value = { findings: hostFindings({ bootPool, bootEnvironments: envs, smb }), unread };
		this.#hostFindingsCache = { at: now, value };
		return value;
	}

	/** The Network page, but at most once a minute: for the notifier, which asks every minute. */
	async networkCached(maxAgeMs = 55_000): Promise<NetworkResponse> {
		const now = Date.now();
		if (this.#networkCache && now - this.#networkCache.at < maxAgeMs) return this.#networkCache.value;
		const value = await this.network();
		this.#networkCache = { at: now, value };
		return value;
	}

	/**
	 * What getting and using a certificate needs, read fresh: the certificates (and which one the web interface presents), the DNS authenticators (id and
	 * name only) and the ACME services TrueNAS offers. Throws when any part can't be read: nothing is decided on a partial picture.
	 */
	async certificateState(): Promise<{ certificates: CertificateRow[]; authenticators: Array<{ id: number; name: string }>; directories: Array<{ uri: string; label: string }> }> {
		const client = this.#requireClient();
		const [certs, auths, servers] = await Promise.all([
			rpc(client, 'certificate.query', certificatesQuery()),
			rpc(client, 'acme.dns.authenticator.query', dnsAuthenticatorsQuery()),
			rpc(client, 'certificate.acme_server_choices', [])
		]);
		const authenticators = (Array.isArray(auths) ? auths : []).flatMap((a) => {
			const r = a as { id?: unknown; name?: unknown };
			return typeof r.id === 'number' && typeof r.name === 'string' ? [{ id: r.id, name: r.name }] : [];
		});
		const directories = Object.entries((servers ?? {}) as Record<string, unknown>).flatMap(([uri, label]) => (typeof label === 'string' ? [{ uri, label }] : []));
		return { certificates: toCertificates(certs, Date.now(), normalizeFingerprint((client.certificate?.fingerprint ?? null))), authenticators, directories };
	}

	/** The Network page: interfaces, settings and certificates, read fresh (a part that fails is listed in `problems`). */
	async network(): Promise<NetworkResponse> {
		const client = this.#requireClient();
		const problems: string[] = [];
		const optional = async <T>(what: string, call: Promise<T>): Promise<T | null> => {
			try {
				return await call;
			} catch (err) {
				problems.push(`${what}: ${(err as Error).message}`);
				return null;
			}
		};
		const [interfaces, settings, routes, certificates] = await Promise.all([
			optional('Interfaces', rpc(client, 'interface.query', interfacesQuery())),
			optional('Network settings', rpc(client, 'network.configuration.config', networkSettingsQuery())),
			optional('Static routes', rpc(client, 'staticroute.query', staticRoutesQuery())),
			optional('Certificates', rpc(client, 'certificate.query', certificatesQuery()))
		]);
		return toNetwork({ interfaces, settings, routes, certificates, problems, uiFingerprint: (client.certificate?.fingerprint ?? null) });
	}

	/** The Cloud sync and Rsync page, read fresh. A part that fails is listed in `problems`; the rest still shows. */
	async syncTasks(): Promise<SyncTasksResponse> {
		const client = this.#requireClient();
		const problems: string[] = [];
		const optional = async <T>(what: string, call: Promise<T>): Promise<T | null> => {
			try {
				return await call;
			} catch (err) {
				problems.push(`${what}: ${(err as Error).message}`);
				return null;
			}
		};
		const [cloud, rsync] = await Promise.all([
			optional('Cloud sync tasks', rpc(client, 'cloudsync.query', cloudsyncQuery())),
			optional('Rsync tasks', rpc(client, 'rsynctask.query', rsyncQuery()))
		]);
		return toSyncTasks({ cloud, rsync, problems, now: Date.now() });
	}

	/** The SSH connections of this server (name and where each goes; never a key), or null when they could not be read. */
	async sshConnections(): Promise<SshConnectionRow[] | null> {
		try {
			const rows = await rpc(this.#requireClient(), 'keychaincredential.query', sshConnectionsQuery());
			return (Array.isArray(rows) ? rows : []).flatMap((r) => {
				const o = r as unknown as { id?: unknown; name?: unknown; attributes?: { host?: unknown } };
				return typeof o.id === 'number' && typeof o.name === 'string' ? [{ id: o.id, name: o.name, host: typeof o.attributes?.host === 'string' ? o.attributes.host : null }] : [];
			});
		} catch {
			return null;
		}
	}

	/** The Replication page, read fresh. A part that fails is listed in `problems`; the rest still shows. */
	async replication(): Promise<ReplicationResponse> {
		const client = this.#requireClient();
		const problems: string[] = [];
		const optional = async <T>(what: string, call: Promise<T>): Promise<T | null> => {
			try {
				return await call;
			} catch (err) {
				problems.push(`${what}: ${(err as Error).message}`);
				return null;
			}
		};
		const [tasks, config] = await Promise.all([
			optional('Replication tasks', rpc(client, 'replication.query', replicationQuery())),
			optional('Replication settings', rpc(client, 'replication.config.config', []))
		]);
		return toReplication({ tasks, config, problems, now: Date.now() });
	}

	/** A VM's display devices as TrueNAS has them now (type, port, listening address), for the console. Never a password. */
	async vmDisplays(vmId: number): Promise<DisplayInfo[]> {
		return toDisplays(await rpc(this.#requireClient(), 'vm.device.query', vmDevicesOfQuery(vmId)));
	}

	/** One VM's devices with every attribute (a display's masked password, a NIC's MAC address): **server side only**, for `vm-edit.ts`, never returned, logged or audited as it is. */
	async vmDeviceRows(vmId: number): Promise<unknown> {
		return rpc(this.#requireClient(), 'vm.device.query', vmDevicesRawQuery(vmId));
	}

	/** The addresses a VM's display may listen on, read fresh. Throws when TrueNAS can't say. */
	async vmBindChoices(): Promise<string[]> {
		return Object.keys((await rpc(this.#requireClient(), 'vm.device.bind_choices', vmBindChoicesQuery())) ?? {});
	}

	/** The names a VM's network card may attach to (host bridges, then interfaces for a MACVLAN), read fresh. Throws when TrueNAS can't say. */
	async vmNicChoices(): Promise<string[]> {
		const c = await rpc(this.#requireClient(), 'vm.device.nic_attach_choices', vmNicChoicesQuery());
		return [...new Set([...(c.BRIDGE ?? []), ...(c.MACVLAN ?? [])])];
	}

	/** The host's PCI and USB devices a VM could be given, read fresh; a part TrueNAS can't answer is null (never taken for "nothing offered"). */
	async vmPassthrough(): Promise<Passthrough> {
		const client = this.#requireClient();
		const ask = async <T>(call: Promise<T>): Promise<T | null> => call.catch(() => null);
		const [iommu, pci, usb, controllers] = await Promise.all([
			ask(rpc(client, 'vm.device.iommu_enabled', vmIommuQuery())),
			ask(rpc(client, 'vm.device.passthrough_device_choices', vmPciChoicesQuery())),
			ask(rpc(client, 'vm.device.usb_passthrough_choices', vmUsbChoicesQuery())),
			ask(rpc(client, 'vm.device.usb_controller_choices', vmUsbControllerChoicesQuery()))
		]);
		return toPassthrough({ iommu, pci, usb, controllers });
	}

	/** The Virtual machines page, read fresh. A part that fails is listed in `problems`; the rest still shows. */
	async vms(): Promise<VmsResponse> {
		const client = this.#requireClient();
		const problems: string[] = [];
		const optional = async <T>(what: string, call: Promise<T>): Promise<T | null> => {
			try {
				return await call;
			} catch (err) {
				problems.push(`${what}: ${(err as Error).message}`);
				return null;
			}
		};
		const [vms, devices, supported, details, availableMemory, maxVcpus] = await Promise.all([
			optional('Virtual machines', rpc(client, 'vm.query', vmsQuery())),
			optional('Devices', rpc(client, 'vm.device.query', vmDevicesQuery())),
			optional('Virtualisation support', rpc(client, 'vm.supports_virtualization', [])),
			optional('Virtualisation details', rpc(client, 'vm.virtualization_details', [])),
			optional('Available memory', rpc(client, 'vm.get_available_memory', [false])),
			optional('Most vCPUs', rpc(client, 'vm.maximum_supported_vcpus', []))
		]);
		const memoryInUse = new Map<number, number>();
		const running = (Array.isArray(vms) ? vms : []).filter((v) => (v as { status?: { state?: string } }).status?.state === 'RUNNING');
		await Promise.all(
			running.map(async (v) => {
				const id = (v as { id: number }).id;
				try {
					memoryInUse.set(id, await rpc(client, 'vm.get_memory_usage', [id]));
				} catch {
					/* a VM that just stopped: no figure */
				}
			})
		);
		return toVms({ vms, devices, memoryInUse, supported, details, availableMemory, maxVcpus, hostCores: this.snapshot().system?.cores ?? null, problems, now: Date.now() });
	}

	/** The System settings page, read fresh. A part that fails is listed in `problems`; the rest still shows. */
	async sysSettings(): Promise<SysSettingsResponse> {
		const client = this.#requireClient();
		const problems: string[] = [];
		const optional = async <T>(what: string, call: Promise<T>): Promise<T | null> => {
			try {
				return await call;
			} catch (err) {
				problems.push(`${what}: ${(err as Error).message}`);
				return null;
			}
		};
		const [config, ntp, timezones, keymaps, v4, v6] = await Promise.all([
			optional('System settings', rpc(client, 'system.general.config', [])),
			optional('NTP servers', rpc(client, 'system.ntpserver.query', ntpServersQuery())),
			optional('Time zones', rpc(client, 'system.general.timezone_choices', [])),
			optional('Keyboard layouts', rpc(client, 'system.general.kbdmap_choices', [])),
			optional('Listen addresses', rpc(client, 'system.general.ui_address_choices', [])),
			optional('Listen addresses (IPv6)', rpc(client, 'system.general.ui_v6address_choices', []))
		]);
		return toSysSettings({ config, ntp, timezones, keymaps, v4, v6, problems, now: Date.now() });
	}

	/**
	 * The Apps settings page: the Docker service, the catalog's trains, the images on the box and (for admins) the registries, read fresh. A part that fails
	 * is listed in `problems`; the rest still shows.
	 */
	async appsSettings(admin: boolean): Promise<AppsSettingsResponse> {
		const client = this.#requireClient();
		const problems: string[] = [];
		const optional = async <T>(what: string, call: Promise<T>): Promise<T | null> => {
			try {
				return await call;
			} catch (err) {
				problems.push(`${what}: ${(err as Error).message}`);
				return null;
			}
		};
		const [status, config, space, catalog, trains, images, registries] = await Promise.all([
			optional('Docker status', rpc(client, 'docker.status', [])),
			optional('Docker settings', rpc(client, 'docker.config', [])),
			// no space is reported while no pool is chosen: that is not a problem to show
			rpc(client, 'app.available_space', []).catch(() => null),
			optional('Catalog', rpc(client, 'catalog.config', [])),
			optional('Catalog trains', rpc(client, 'catalog.trains', [])),
			optional('Images', rpc(client, 'app.image.query', appImagesQuery())),
			admin ? optional('Registries', rpc(client, 'app.registry.query', appRegistriesQuery())) : Promise.resolve(null)
		]);
		return toAppsSettings({ status, config, space, catalog, trains, images, registries, pools: this.poolNames(), apps: this.installedAppNames(), problems, admin, now: Date.now() });
	}

	/** Every address the box has now (IPv4 and IPv6, link-local ones left out): a new address must not be one of them. Read fresh. */
	async addressesInUse(): Promise<string[]> {
		const rows = await rpc(this.#requireClient(), 'interface.ip_in_use', [{ ipv4: true, ipv6: true, ipv6_link_local: false, loopback: false, any: false, static: false }]);
		return rows.map((r) => String(r.address).toLowerCase()).filter(Boolean);
	}

	/** What TrueNAS would wipe from the network settings when the staged interface changes are applied (gateway, name servers): ask after staging, before the commit. */
	async networkConfigToBeRemoved(): Promise<string[]> {
		return [...(await rpc(this.#requireClient(), 'interface.network_config_to_be_removed', []))];
	}

	/**
	 * The iSCSI page: the service, the targets with their groups and LUNs, extents, portals, initiator groups, CHAP credentials (never their
	 * secrets) and who is connected, read fresh. A part that fails is listed in `problems`; the rest still shows.
	 */
	async iscsi(): Promise<IscsiResponse> {
		const client = this.#requireClient();
		const problems: string[] = [];
		const optional = async <T>(what: string, call: Promise<T>): Promise<T | null> => {
			try {
				return await call;
			} catch (err) {
				problems.push(`${what}: ${(err as Error).message}`);
				return null;
			}
		};
		const [service, global, targets, extents, portals, initiators, auth, links, sessions] = await Promise.all([
			optional('Service', rpc(client, 'service.query', serviceStateQuery('iscsitarget'))),
			optional('Settings', rpc(client, 'iscsi.global.config', iscsiConfigQuery())),
			optional('Targets', rpc(client, 'iscsi.target.query', iscsiTargetsQuery())),
			optional('Extents', rpc(client, 'iscsi.extent.query', iscsiExtentsQuery())),
			optional('Portals', rpc(client, 'iscsi.portal.query', iscsiPortalsQuery())),
			optional('Initiator groups', rpc(client, 'iscsi.initiator.query', iscsiInitiatorsQuery())),
			optional('Credentials', rpc(client, 'iscsi.auth.query', iscsiAuthQuery())),
			optional('LUNs', rpc(client, 'iscsi.targetextent.query', iscsiLinksQuery())),
			optional('Sessions', rpc(client, 'iscsi.global.sessions', iscsiSessionsQuery()))
		]);
		return toIscsi({ service: toIscsiService(service), global, targets, extents, portals, initiators, auth, links, sessions, problems, now: Date.now() });
	}

	/**
	 * The NVMe-oF page: the service, subsystems with their namespaces, the ports they are offered on, the hosts allowed on them and who is connected,
	 * read fresh. A part that fails is listed in `problems`; the rest still shows. Never the hosts' DH-HMAC-CHAP keys (see NVME_HOST_FIELDS).
	 */
	async nvmeof(): Promise<NvmeResponse> {
		const client = this.#requireClient();
		const problems: string[] = [];
		const optional = async <T>(what: string, call: Promise<T>): Promise<T | null> => {
			try {
				return await call;
			} catch (err) {
				problems.push(`${what}: ${(err as Error).message}`);
				return null;
			}
		};
		const [service, global, subsystems, namespaces, ports, hosts, portLinks, sessions] = await Promise.all([
			optional('Service', rpc(client, 'service.query', serviceStateQuery('nvmet'))),
			optional('Settings', rpc(client, 'nvmet.global.config', nvmeConfigQuery())),
			optional('Subsystems', rpc(client, 'nvmet.subsys.query', nvmeSubsysQuery())),
			optional('Namespaces', rpc(client, 'nvmet.namespace.query', nvmeNamespacesQuery())),
			optional('Ports', rpc(client, 'nvmet.port.query', nvmePortsQuery())),
			optional('Hosts', rpc(client, 'nvmet.host.query', nvmeHostsQuery())),
			optional('Port links', rpc(client, 'nvmet.port_subsys.query', nvmePortLinksQuery())),
			optional('Sessions', rpc(client, 'nvmet.global.sessions', nvmeSessionsQuery()))
		]);
		// a host's links one host at a time: asking for them all makes TrueNAS return the hosts' keys or fail (see nvmeHostLinksQuery)
		const hostIds = (Array.isArray(hosts) ? hosts : []).map((h) => (h as { id?: unknown }).id).filter((n): n is number => typeof n === 'number');
		let hostLinks: unknown[] | null = null;
		if (hosts !== null) {
			if (hostIds.length > 200) problems.push('Host links: more than 200 hosts, the links are not read');
			else {
				const perHost = await Promise.all(hostIds.map(async (hostId) => ((((await optional('Host links', rpc(client, 'nvmet.host_subsys.query', nvmeHostLinksQuery(hostId))))) ?? []) as unknown[]).map((row) => ({ ...(row as object), host: hostId }))));
				hostLinks = perHost.flat();
			}
		}
		return toNvme({ service: toNvmeService(service), global, subsystems, namespaces, ports, hosts, portLinks, hostLinks, sessions, problems, now: Date.now() });
	}

	/** The zvols that can hold a namespace and the addresses a TCP port may use, read fresh (the forms and the checks before a change use them). */
	async nvmeChoices(): Promise<NvmeChoices> {
		const client = this.#requireClient();
		const [zvols, addresses] = await Promise.all([rpc(client, 'iscsi.extent.disk_choices', iscsiDiskChoicesQuery()), rpc(client, 'nvmet.port.transport_address_choices', nvmeAddressChoicesQuery())]);
		const asRecord = (v: unknown): Record<string, string> =>
			v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => typeof x === 'string') as Array<[string, string]>) : {};
		return { zvols: asRecord(zvols), addresses: Object.keys(asRecord(addresses)) };
	}

	/**
	 * The S3 page: the service, its settings, the buckets and the access keys (never a secret), read fresh. A part that fails is listed in
	 * `problems`; the rest still shows.
	 */
	async s3(): Promise<S3Response> {
		const client = this.#requireClient();
		const problems: string[] = [];
		const optional = async <T>(what: string, call: Promise<T>): Promise<T | null> => {
			try {
				return await call;
			} catch (err) {
				problems.push(`${what}: ${(err as Error).message}`);
				return null;
			}
		};
		const [service, config, buckets, keys] = await Promise.all([
			optional('Service', rpc(client, 'service.query', serviceStateQuery('s3'))),
			optional('Settings', rpc(client, 's3.config', s3ConfigQuery())),
			optional('Buckets', rpc(client, 'sharing.s3.query', s3BucketsQuery())),
			optional('Access keys', rpc(client, 's3.accesskey.query', s3KeysQuery()))
		]);
		return toS3({ service, config, buckets, keys, problems, now: Date.now() });
	}

	/** What the S3 forms can pick from, read fresh (the checks before a change use it too). */
	async s3Choices(): Promise<S3Choices> {
		const client = this.#requireClient();
		const [addresses, certificates, accounts] = await Promise.all([rpc(client, 's3.bindip_choices', s3AddressChoicesQuery()), rpc(client, 'certificate.query', certificatesQuery()), this.accounts()]);
		return toS3Choices(addresses, certificates, accounts);
	}

	/** Which of these datasets exist, with their type and whether they are locked. */
	async datasetsNamed(names: string[]): Promise<Array<{ name: string; type: string; locked: boolean }>> {
		if (!names.length) return [];
		const rows = await rpc(this.#requireClient(), 'pool.dataset.query', datasetsNamedQuery(names));
		return (Array.isArray(rows) ? rows : []).map((r) => {
			const d = r as unknown as { id?: unknown; type?: unknown; locked?: unknown };
			const type = d.type && typeof d.type === 'object' ? (d.type as { value?: unknown }).value : d.type;
			return { name: String(d.id ?? ''), type: String(type ?? ''), locked: d.locked === true };
		});
	}

	/** The sub-folders of one folder under /mnt (names of directories only), read fresh. The caller has checked the path (`browsePathProblem`). */
	async listFolders(path: string): Promise<BrowseResponse> {
		const rows = await rpc(this.#requireClient(), 'filesystem.listdir', [path, folderFilters(), folderOptions()] as never);
		return toBrowse(path, rows);
	}

	/** The .iso files of the chosen folder and of its direct sub-folders, read fresh. The caller has checked the folder (`isoFolderProblem`). */
	async listIsos(folder: string): Promise<{ isos: IsoFile[]; truncated: boolean }> {
		const client = this.#requireClient();
		const first = toIsoRead(folder, '', await rpc(client, 'filesystem.listdir', [folder, [], isoOptions()] as never));
		const parts: IsoFile[][] = [first.files];
		for (const sub of first.folders.slice(0, subfolderLimit)) {
			try {
				parts.push(toIsoRead(`${folder}/${sub}`, sub, await rpc(client, 'filesystem.listdir', [`${folder}/${sub}`, [], isoOptions()] as never)).files);
			} catch {
				// a sub-folder that can't be read (permissions) is left out
			}
		}
		return joinIsos(parts);
	}

	/** The zvols that can become an extent and the addresses a portal may listen on, read fresh (the forms and the checks before a change use them). */
	async iscsiChoices(): Promise<IscsiChoices> {
		const client = this.#requireClient();
		const [disks, listen] = await Promise.all([rpc(client, 'iscsi.extent.disk_choices', iscsiDiskChoicesQuery()), rpc(client, 'iscsi.portal.listen_ip_choices', iscsiListenChoicesQuery())]);
		const asRecord = (v: unknown): Record<string, string> =>
			v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => typeof x === 'string') as Array<[string, string]>) : {};
		return { disks: asRecord(disks), listen: Object.keys(asRecord(listen)) };
	}

	/** The services and what stands out about each, read fresh (for the notifier; the System page reads more). */
	async serviceRows(): Promise<ServiceRow[]> {
		const rows = await rpc(this.#requireClient(), 'service.query', servicesQuery());
		const on = (s: { enabled?: unknown }) => s.enabled !== false;
		return toServices(rows, { cifs: this.#smbShares.filter(on).length, nfs: this.#nfsShares.filter(on).length });
	}

	/** One service's state and boot setting, read fresh (before it is started, stopped or restarted). Null when TrueNAS has no such service. */
	async serviceTarget(service: string): Promise<ServiceTarget | null> {
		return toServiceTarget(await rpc(this.#requireClient(), 'service.query', serviceStateQuery(service)), service);
	}

	/** What TrueNAS offers to install right now (its status, the train of the new version, whether a download runs), read fresh before an update is installed. */
	async updateTarget(): Promise<UpdateTarget> {
		const client = this.#requireClient();
		const [status, available] = await Promise.all([rpc(client, 'update.status', []), rpc(client, 'update.available_versions', updateVersionsQuery())]);
		return toUpdateTarget(status, available, typeof this.#system?.version === 'string' ? this.#system.version : null);
	}

	/** One pool's state and latest scan, read fresh (before a scrub is started or stopped). Null when TrueNAS has no such pool. */
	async scrubTarget(name: string): Promise<ScrubTarget | null> {
		return toScrubTarget(await rpc(this.#requireClient(), 'pool.query', poolScanQuery(name)), name);
	}

	/**
	 * How TrueNAS's directory service stands (type, state, domain, the name it is registered under), read fresh. Null when either read failed, so a change is never
	 * decided on a partial answer. The bind credential in the config answer is never passed on (`toDirectory`).
	 */
	async directoryInfo(): Promise<DirectoryInfo | null> {
		try {
			const client = this.#requireClient();
			const [status, config] = await Promise.all([rpc(client, 'directoryservices.status', []), rpc(client, 'directoryservices.config', [])]);
			return toDirectory(status, config);
		} catch {
			return null;
		}
	}

	/** The boot environments, read fresh. Null when TrueNAS could not answer, so a change is never decided on a partial answer. */
	async bootEnvironments(): Promise<BootEnv[] | null> {
		try {
			return toBootEnvironments(await rpc(this.#requireClient(), 'boot.environment.query', bootEnvironmentsQuery()));
		} catch {
			return null;
		}
	}

	/**
	 * The boot pool: health, space, last scan and its disks (with model and temperature), read fresh. Null when TrueNAS could not answer, so it is never taken for "fine".
	 * The disks are a courtesy: without them the pool still shows, with device names only.
	 */
	async bootPool(): Promise<ZfsPool | null> {
		try {
			const client = this.#requireClient();
			const state = await rpc(client, 'boot.get_state', bootStateQuery());
			const [rows, temps] = await Promise.all([rpc(client, 'disk.query', disksQuery()).catch(() => null), rpc(client, 'disk.temperatures', []).catch(() => null)]);
			return toBootPool(state, toDisks(rows, temps));
		} catch {
			return null;
		}
	}

	/** The boot pool, but at most once a minute: for the notifier, which asks every minute. */
	async bootPoolCached(maxAgeMs = 55_000): Promise<ZfsPool | null> {
		const now = Date.now();
		if (this.#bootPoolCache && now - this.#bootPoolCache.at < maxAgeMs) return this.#bootPoolCache.value;
		const value = await this.bootPool();
		this.#bootPoolCache = { at: now, value };
		return value;
	}

	/**
	 * The SMB and NFS service settings page, and the facts the change rules decide on: the two configurations, the addresses each may listen on, whether each service runs and starts at boot,
	 * and whether the server is bound to a directory. Each part is read on its own and is null when TrueNAS could not answer (and then no change is decided on it).
	 */
	async shareSettings(): Promise<ShareSettingsResponse> {
		const client = this.#requireClient();
		const [smb, nfs, smbAddr, nfsAddr, smbSvc, nfsSvc, dir] = await Promise.all([
			rpc(client, 'smb.config', smbConfigQuery()).catch(() => null),
			rpc(client, 'nfs.config', nfsConfigQuery()).catch(() => null),
			rpc(client, 'smb.bindip_choices', smbBindipQuery()).catch(() => null),
			rpc(client, 'nfs.bindip_choices', nfsBindipQuery()).catch(() => null),
			this.serviceTarget('cifs').catch(() => null),
			this.serviceTarget('nfs').catch(() => null),
			this.directoryInfo()
		]);
		const out: ShareSettingsResponse = {
			smb: toSmbSettings(smb),
			nfs: toNfsSettings(nfs),
			smbAddresses: toAddresses(smbAddr),
			nfsAddresses: toAddresses(nfsAddr),
			smbService: { state: smbSvc?.state ?? null, enabled: smbSvc ? smbSvc.enabled : null },
			nfsService: { state: nfsSvc?.state ?? null, enabled: nfsSvc ? nfsSvc.enabled : null },
			directoryBound: dir ? dir.type !== null : null,
			problems: [],
			readAt: Date.now()
		};
		if (!out.smb) out.problems.push('The SMB settings could not be read.');
		if (!out.nfs) out.problems.push('The NFS settings could not be read.');
		if (out.smb && out.smbAddresses === null) out.problems.push('The addresses SMB may listen on could not be read.');
		if (out.nfs && out.nfsAddresses === null) out.problems.push('The addresses NFS may listen on could not be read.');
		return out;
	}

	/**
	 * One SMB share's own permission list and what the change rules decide on, all read fresh: the share names, the list (null when TrueNAS could not answer), and the users and groups a name can be looked up in.
	 * A part that could not be read is null and stops the change.
	 */
	/** One NFS share's access options and the accounts a mapping may name, read fresh: 'unreadable' when the share list could not be read, null when there is no such share. */
	async nfsShareOptions(id: number): Promise<{ facts: NfsOptionsFacts | null | 'unreadable'; accounts: NfsAccountFacts | null }> {
		const client = this.#requireClient();
		const [shares, accounts] = await Promise.all([rpc(client, 'sharing.nfs.query', nfsSharesQuery()).catch(() => null), this.accounts().catch(() => null)]);
		const facts: NfsOptionsFacts | null | 'unreadable' = !Array.isArray(shares)
			? 'unreadable'
			: (() => {
					const found = shares.find((x) => (x as { id?: unknown }).id === id);
					return found ? (toNfsOptions(found) ?? 'unreadable') : null;
				})();
		return { facts, accounts: accounts ? { users: accounts.users.map((u) => ({ name: u.username, uid: u.uid })), groups: accounts.groups.map((g) => ({ name: g.name, gid: g.gid })) } : null };
	}

	/** One SMB share's access options, read fresh: 'unreadable' when the share list could not be read, null when there is no such share. */
	async smbShareOptions(share: string): Promise<ShareOptionsFacts | null | 'unreadable'> {
		const client = this.#requireClient();
		const shares = await rpc(client, 'sharing.smb.query', smbSharesQuery()).catch(() => null);
		if (!Array.isArray(shares)) return 'unreadable';
		const found = shares.find((x) => (x as { name?: unknown }).name === share);
		return found ? (toShareOptions(found) ?? 'unreadable') : null;
	}

	async smbShareAclFacts(share: string): Promise<ShareAclFacts> {
		const client = this.#requireClient();
		const [shares, acl, accounts] = await Promise.all([
			rpc(client, 'sharing.smb.query', smbSharesQuery()).catch(() => null),
			rpc(client, 'sharing.smb.getacl', smbShareAclQuery(share)).catch(() => null),
			this.accounts().catch(() => null)
		]);
		return {
			shareNames: Array.isArray(shares) ? shares.map((s) => String((s as { name?: unknown }).name)) : null,
			current: acl ? toShareAcl(acl) : null,
			users: accounts ? accounts.users.map((u) => ({ name: u.username, uid: u.uid, local: u.local, smb: u.smb })) : null,
			groups: accounts ? accounts.groups.map((g) => ({ name: g.name, gid: g.gid, local: g.local, smb: g.smb })) : null
		};
	}

	/**
	 * The SSH service settings, and the facts the change rules decide on: the configuration (picked field by field: `ssh.config` holds the host's private keys), the interfaces it may listen on and whether
	 * the service runs. Each part is read on its own and is null when TrueNAS could not answer (and then no change is decided on it).
	 */
	async sshSettings(): Promise<SshSettingsResponse> {
		const client = this.#requireClient();
		const [cfg, ifaces, svc] = await Promise.all([
			rpc(client, 'ssh.config', sshConfigQuery()).catch(() => null),
			rpc(client, 'ssh.bindiface_choices', sshBindifaceQuery()).catch(() => null),
			this.serviceTarget('ssh').catch(() => null)
		]);
		const out: SshSettingsResponse = { ssh: toSshSettings(cfg), interfaces: toInterfaces(ifaces), state: svc?.state ?? null, atBoot: svc ? svc.enabled : null, problems: [], readAt: Date.now() };
		if (!out.ssh) out.problems.push('The SSH settings could not be read.');
		else if (out.interfaces === null) out.problems.push('The interfaces SSH may listen on could not be read.');
		return out;
	}

	/**
	 * The UPS service settings, the drivers and ports TrueNAS offers and whether the service runs. `ups.config` returns the monitor password: only fields are picked from it. Each part is read on its
	 * own and is null when TrueNAS could not answer (and then no change is decided on it).
	 */
	async upsSettings(): Promise<UpsSettingsResponse> {
		const client = this.#requireClient();
		const [cfg, drivers, ports, svc] = await Promise.all([
			rpc(client, 'ups.config', upsConfigQuery()).catch(() => null),
			rpc(client, 'ups.driver_choices', upsDriverChoicesQuery()).catch(() => null),
			rpc(client, 'ups.port_choices', upsPortChoicesQuery()).catch(() => null),
			this.serviceTarget('ups').catch(() => null)
		]);
		const out: UpsSettingsResponse = { ups: toUpsSettings(cfg), choices: toUpsChoices(drivers, ports), state: svc?.state ?? null, atBoot: svc ? svc.enabled : null, problems: [], readAt: Date.now() };
		if (!out.ups) out.problems.push('The UPS settings could not be read.');
		else if (out.choices === null) out.problems.push('The drivers and ports TrueNAS offers could not be read.');
		return out;
	}

	/** The SNMP service settings (the community string and the SNMPv3 secrets are never passed on) and whether the service runs. */
	async snmpSettings(): Promise<SnmpSettingsResponse> {
		const client = this.#requireClient();
		const [cfg, svc] = await Promise.all([rpc(client, 'snmp.config', snmpConfigQuery()).catch(() => null), this.serviceTarget('snmp').catch(() => null)]);
		const out: SnmpSettingsResponse = { snmp: toSnmpSettings(cfg), state: svc?.state ?? null, atBoot: svc ? svc.enabled : null, problems: [], readAt: Date.now() };
		if (!out.snmp) out.problems.push('The SNMP settings could not be read.');
		return out;
	}

	/** The Boot environments page: the boot pool and the environments, each read on its own so one failing does not hide the other. */
	async boot(): Promise<BootResponse> {
		const [pool, environments] = await Promise.all([this.bootPool(), this.bootEnvironments()]);
		const problems: string[] = [];
		if (!pool) problems.push('The boot pool could not be read.');
		if (!environments) problems.push('The boot environments could not be read.');
		return { pool, environments: environments ?? [], problems, readAt: Date.now() };
	}

	/** The Directory services page: the state, plus a host name to offer in the join form. */
	async directory(): Promise<DirectoryResponse> {
		const info = await this.directoryInfo();
		const empty: DirectoryInfo = { type: null, status: null, statusMessage: null, domain: null, hostname: null, realm: null, credentialType: null, dnsUpdates: null, accountCache: null, site: null, computerAccountOu: null };
		return { info: info ?? empty, suggestedHostname: suggestHostname(this.#system?.hostname), problems: info ? [] : ['The directory service could not be read.'], readAt: Date.now() };
	}

	/** One pool's id, state and upgrade flag, read fresh (before its ZFS features are upgraded). Null when TrueNAS has no such pool. */
	async upgradeTarget(name: string): Promise<UpgradeTarget | null> {
		return toUpgradeTarget(await rpc(this.#requireClient(), 'pool.query', poolUpgradeQuery(name)), name);
	}

	/** What the create-pool form needs, read fresh: the free disks and the names a new pool can't take. Nothing is cached: a disk may be used a second ago. */
	async poolCreateState(): Promise<{ free: FreeDisks; taken: string[] }> {
		const client = this.#requireClient();
		const [unused, pools] = await Promise.all([rpc(client, 'disk.details', unusedDisksQuery()), rpc(client, 'pool.query', poolTopologyQuery())]);
		const free = toFreeDisks(unused, pools);
		return { free, taken: [...new Set([...poolNames(pools), ...free.marked_pools])] };
	}

	/**
	 * One pool's layout (with each disk's guid) and the free disks, read fresh before the pool is changed. Null when TrueNAS has no such pool. Nothing is
	 * cached: a disk may have been used a second ago. `id` is what the change calls refer to the pool by.
	 */
	async poolEditState(name: string): Promise<{ id: number; pool: EditablePool; free: FreeDisks } | null> {
		const client = this.#requireClient();
		const [pools, disks, unused, all] = await Promise.all([
			rpc(client, 'pool.query', poolEditQuery(name)),
			rpc(client, 'disk.query', disksQuery()),
			rpc(client, 'disk.details', unusedDisksQuery()),
			rpc(client, 'pool.query', poolTopologyQuery())
		]);
		const [pool] = toZfsPools({ pools, scrubs: null, disks: toDisks(disks, null), roots: new Map() });
		if (!pool || pool.name !== name) return null;
		return { id: pool.id, pool, free: toFreeDisks(unused, all) };
	}

	/** One disk's identifier (it contains the serial number), for the `pool.replace` call only: never returned to the browser. Null when TrueNAS has no such disk. */
	async diskIdentifier(name: string): Promise<string | null> {
		const rows = (await rpc(this.#requireClient(), 'disk.query', diskIdentifierQuery(name))) as unknown as { identifier?: unknown }[];
		const id = rows[0]?.identifier;
		return typeof id === 'string' && id ? id : null;
	}

	/** A pool and its scrub schedules, read fresh (before a schedule is created or changed). Null when TrueNAS has no such pool. */
	async scrubScheduleState(name: string): Promise<ScrubScheduleState | null> {
		const client = this.#requireClient();
		const [pools, scrubs] = await Promise.all([rpc(client, 'pool.query', poolIdQuery(name)), rpc(client, 'pool.scrub.query', scrubTasksQuery())]);
		return toScrubScheduleState(pools, scrubs, name);
	}

	/** Takes a space sample when one is due. Quiet on failure: the next check tries again. */
	async #sampleSpace(): Promise<void> {
		const client = this.#opts.client;
		if (!client || !this.#pools.length || !this.#space.due()) return;
		try {
			const datasets = await rpc(client, 'pool.dataset.query', spaceDatasetsQuery());
			await this.#space.record(toSample(this.#pools, datasets));
		} catch (err) {
			this.#opts.log?.(`space sample skipped: ${(err as Error).message}`);
		}
	}

	#reportingIndex: { at: number; index: ReportingIndex; disks: Map<string, ZfsDisk> } | null = null;
	readonly #reportingCache = new Map<string, { at: number; value: ReportResponse }>();

	/** Which graphs, interfaces and disks the box has (cached ten minutes: they change when hardware does). */
	async #reportingIndexNow() {
		const cached = this.#reportingIndex;
		if (cached && Date.now() - cached.at < 10 * 60_000) return cached;
		const client = this.#requireClient();
		const [graphs, disks] = await Promise.all([rpc(client, 'reporting.netdata_graphs', reportingGraphsQuery()), rpc(client, 'disk.query', disksQuery()).catch(() => [])]);
		this.#reportingIndex = { at: Date.now(), index: toReportingIndex(graphs), disks: toDisks(disks, null) };
		return this.#reportingIndex;
	}

	/**
	 * The Monitoring page: one group of graphs (system, network or disks) for a range, all on one time grid. Cached for 20 seconds, so
	 * several browsers and the page's own refresh don't each ask the box (a year of data takes a few seconds to read).
	 */
	async reporting(range: Range, group: Group): Promise<ReportResponse> {
		const key = `${range}:${group}`;
		const hit = this.#reportingCache.get(key);
		if (hit && Date.now() - hit.at < 20_000) return hit.value;
		const client = this.#requireClient();
		const { index, disks } = await this.#reportingIndexNow();
		const requests = requestsFor(group, index);
		const results = requests.length ? await rpc(client, 'reporting.netdata_get_data', reportingDataQuery(requests, range)) : [];
		const value = toReportResponse({ group, range, index, results, diskInfo: disks });
		this.#reportingCache.set(key, { at: Date.now(), value });
		return value;
	}

	async accounts(): Promise<AccountsResponse> {
		const client = this.#requireClient();
		const [users, groups] = await Promise.all([rpc(client, 'user.query', usersQuery()), rpc(client, 'group.query', groupsQuery())]);
		return toAccounts(users, groups, Date.now());
	}

	/**
	 * One dataset as the editor needs it, read fresh (never cached: the editor decides on it).
	 * Throws UnknownDataset when it doesn't exist on the box's pools.
	 */
	/** A dataset's user and group quotas, read now. A kind that could not be read is null. */
	async datasetQuotas(name: string): Promise<{ users: AccountQuotaRow[] | null; groups: AccountQuotaRow[] | null }> {
		const client = this.#requireClient();
		this.assertDataset(name);
		const read = async (kind: QuotaKind): Promise<AccountQuotaRow[] | null> => {
			try {
				return toAccountQuotaRows(await rpc(client, 'pool.dataset.get_quota', datasetQuotasQuery(name, kind)), kind);
			} catch {
				return null;
			}
		};
		const [users, groups] = await Promise.all([read('USER'), read('GROUP')]);
		return { users, groups };
	}

	async datasetDetail(name: string): Promise<DatasetDetail> {
		const client = this.#requireClient();
		this.assertDataset(name);
		// The dataset first: the other calls fail with obscure errors for a name that doesn't exist.
		const rows = await rpc(client, 'pool.dataset.query', datasetDetailQuery(name));
		const raw = Array.isArray(rows) ? rows[0] : undefined;
		if (!raw) throw new UnknownDataset(`No dataset ${name} on this box's pools`);
		const [children, snapshots, attachments] = await Promise.all([
			rpc(client, 'pool.dataset.query', datasetDescendantsQuery(name)),
			rpc(client, 'pool.dataset.snapshot_count', [name]),
			rpc(client, 'pool.dataset.attachments', [name])
		]);
		const detail = toDatasetDetail({ raw, children: datasetTotal(children), snapshots: Number(snapshots) || 0, attachments });
		// The apps' mounts come from the hub's own app list (no extra call).
		detail.app_holds = appsHolding(this.#apps, detail.mountpoint);
		return detail;
	}

	/**
	 * What TrueNAS says about one path of the files root (which mirrors /mnt): type, owner, mode and
	 * whether it has an ACL. Read fresh. Only paths on the box's own pools.
	 */
	async pathInfo(path: string): Promise<{ type: string; mode: number; uid: number | null; gid: number | null; user: string | null; group: string | null; acl: boolean; mountpoint: boolean }> {
		const client = this.#requireClient();
		const pool = path.split('/').filter(Boolean)[0] ?? '';
		this.assertDataset(pool);
		const s = (await rpc(client, 'filesystem.stat', [`/mnt${path}`])) as unknown as Record<string, unknown>;
		return {
			type: String(s.type ?? ''),
			mode: Number(s.mode ?? 0) & 0o7777,
			uid: typeof s.uid === 'number' ? s.uid : null,
			gid: typeof s.gid === 'number' ? s.gid : null,
			user: typeof s.user === 'string' ? s.user : null,
			group: typeof s.group === 'string' ? s.group : null,
			acl: Boolean(s.acl),
			mountpoint: Boolean(s.is_mountpoint)
		};
	}

	/**
	 * One path's ACL, every permission bit spelled out (not TrueNAS's "simplified" labels) and owner/group names
	 * resolved. Read fresh. Only paths on the box's own pools.
	 */
	async aclInfo(path: string): Promise<AclDoc> {
		const client = this.#requireClient();
		const pool = path.split('/').filter(Boolean)[0] ?? '';
		this.assertDataset(pool);
		return normalizeAcl(await rpc(client, 'filesystem.getacl', [`/mnt${path}`, false, true]));
	}

	/** After Remora created, changed or deleted a dataset: drop cached pages and tell the browsers now. */
	datasetsChangedByWrite(): void {
		this.#datasetsVersion++;
		this.#datasetCache.clear();
		this.#broadcast({ type: 'datasets-changed', data: this.#datasetsVersion });
	}

	/** Throws UnknownDataset unless the name is well-formed and on one of the box's pools (not boot-pool). */
	assertDataset(dataset: string): void {
		const pool = dataset.split('/')[0];
		if (!isDatasetName(dataset) || !this.#pools.some((p) => p.name === pool)) {
			throw new UnknownDataset(`No dataset ${dataset} on this box's pools`);
		}
	}

	/** After Remora created or deleted snapshots: drop cached lists and tell browsers (events may follow too). */
	snapshotsChangedBy(datasets: string[]): void {
		for (const d of datasets) this.#changedSnapshotDatasets.add(d);
		this.#emitSnapshotsChanged();
	}

	#emitSnapshotsChanged(): void {
		const datasets = [...this.#changedSnapshotDatasets];
		this.#changedSnapshotDatasets.clear();
		// A recursive task snapshots children too: drop cached lists at or below each dataset.
		for (const key of this.#snapshotCache.keys()) {
			if (datasets.some((d) => key === d || key.startsWith(`${d}/`))) this.#snapshotCache.delete(key);
		}
		this.#snapshotsVersion++;
		this.#broadcast({ type: 'snapshots-changed', data: { version: this.#snapshotsVersion, datasets } });
	}

	// --- loading ------------------------------------------------------------------------------

	#jobsClient(): RpcClient {
		return this.#opts.jobsClient ?? this.#requireClient();
	}

	#requireClient(): RpcClient {
		const client = this.#opts.client;
		if (!client) throw new Error(this.#opts.configError ?? 'Remora is not connected to a TrueNAS box');
		return client;
	}

	async #loadAll(): Promise<void> {
		await Promise.allSettled([
			this.#loadSystem(),
			this.#loadPools(),
			this.#loadAlerts(),
			this.#loadJobs(),
			this.#loadShares(),
			this.#loadApps(),
			this.#loadSnapshotTasks()
		]);
		this.#broadcast({ type: 'snapshot', data: this.snapshot() });
	}

	async #guard(what: string, fn: () => Promise<void>): Promise<void> {
		try {
			await fn();
		} catch (err) {
			this.#opts.log?.(`loading ${what} failed: ${(err as Error).message}`);
		}
	}

	#loadSystem(): Promise<void> {
		return this.#guard('system info', async () => {
			const info = await rpc(this.#requireClient(), 'system.info', []);
			this.#system = project<SystemSummary>(info, SYSTEM_FIELDS);
			this.#broadcast({ type: 'system', data: this.#system });
			await this.#checkPin();
		});
	}

	/** Warns only when the box serves a newer API version than the pinned one. */
	async #checkPin(): Promise<void> {
		const discover = this.#opts.currentApiVersion;
		if (!discover) return;
		try {
			const pin = checkPin(await discover(), API_VERSION);
			this.#pinWarning = pin.status === 'match' ? null : pin.message;
			if (this.#pinWarning) this.#opts.log?.(this.#pinWarning);
		} catch (err) {
			this.#opts.log?.(`could not read the box's API versions: ${(err as Error).message}`);
		}
		this.#broadcast({ type: 'connection', data: this.connectionStatus() });
	}

	#loadPools(): Promise<void> {
		return this.#guard('pools', async () => {
			const client = this.#requireClient();
			const pools = (await rpc(client, 'pool.query', poolQuery())) as Pool[];
			this.#pools = await this.#withUsableLeft(client, pools);
			this.#broadcast({ type: 'pools', data: this.#pools });
		});
	}

	/** Adds each pool's usable space left (its root dataset's available). A failure only leaves the field out. */
	async #withUsableLeft(client: RpcClient, pools: Pool[]): Promise<Pool[]> {
		const names = pools.map((p) => String(p.name ?? '')).filter(Boolean);
		if (!names.length) return pools;
		try {
			const rows = await rpc(client, 'pool.dataset.query', poolRootsAvailableQuery(names));
			const left = new Map<string, number>();
			for (const r of Array.isArray(rows) ? rows : []) {
				const row = r as { id?: unknown; available?: { parsed?: unknown } };
				const n = Number(row.available?.parsed);
				if (typeof row.id === 'string' && Number.isFinite(n)) left.set(row.id, n);
			}
			return pools.map((p) => (left.has(String(p.name)) ? { ...p, usable_left: left.get(String(p.name))! } : p));
		} catch (err) {
			this.#opts.log?.(`loading the pools' usable space failed: ${(err as Error).message}`);
			return pools;
		}
	}

	#loadShares(): Promise<void> {
		return this.#guard('shares', async () => {
			const client = this.#requireClient();
			const [smb, nfs] = await Promise.all([rpc(client, 'sharing.smb.query', smbSharesQuery()), rpc(client, 'sharing.nfs.query', nfsSharesQuery())]);
			this.#smbShares = smb as SmbShare[];
			this.#nfsShares = nfs as NfsShare[];
			this.#broadcast({ type: 'shares', data: { smb: this.#smbShares, nfs: this.#nfsShares } });
		});
	}

	#loadApps(): Promise<void> {
		return this.#guard('apps', async () => {
			const apps = (await rpc(this.#requireClient(), 'app.query', appsQuery())) as App[];
			// Project again in case a fixture or a future API version returns more than was selected.
			this.#apps = apps.map((a) => project<App>(a, APP_FIELDS));
			this.#broadcast({ type: 'apps', data: this.#apps });
		});
	}

	#loadSnapshotTasks(): Promise<void> {
		return this.#guard('snapshot tasks', async () => {
			const previous = new Map(this.#snapshotTasks.map((t) => [t.id, lastSnapshot(t)]));
			const tasks = (await rpc(this.#requireClient(), 'pool.snapshottask.query', snapshotTasksQuery())) as SnapshotTask[];
			this.#snapshotTasks = tasks.map((t) => project<SnapshotTask>(t, SNAPSHOT_TASK_FIELDS));
			this.#broadcast({ type: 'snapshot-tasks', data: this.#snapshotTasks });
			// A task that took a new snapshot changed the lists under its dataset, even if no snapshot event came.
			const ran = this.#snapshotTasks.filter((t) => previous.has(t.id) && previous.get(t.id) !== lastSnapshot(t));
			if (ran.length) {
				for (const t of ran) this.#changedSnapshotDatasets.add(String(t.dataset));
				this.#emitSnapshotsChanged();
			}
		});
	}

	/** Re-reads the periodic snapshot tasks now, e.g. right after Remora changed one. */
	refreshSnapshotTasks(): Promise<void> {
		return this.#loadSnapshotTasks();
	}

	/** What changing task `id` this way would do to snapshots that already exist: change type → snapshot names. Changes nothing. */
	taskRetention(id: number, data: Record<string, unknown>): Promise<Record<string, string[]>> {
		return rpc(this.#requireClient(), 'pool.snapshottask.update_will_change_retention_for', taskRetentionQuery(id, data)) as Promise<Record<string, string[]>>;
	}

	/** What deleting task `id` would do to the snapshots it made: change type → snapshot names. Changes nothing. */
	taskDeleteRetention(id: number): Promise<Record<string, string[]>> {
		return rpc(this.#requireClient(), 'pool.snapshottask.delete_will_change_retention_for', taskDeleteRetentionQuery(id)) as Promise<Record<string, string[]>>;
	}

	/** Re-reads shares now, e.g. right after Remora changed one (push events follow too). */
	refreshShares(): Promise<void> {
		return this.#loadShares();
	}

	/** Details of an app's pending upgrade (versions, changelog), on demand. */
	/** The older versions an app could be rolled back to, read fresh from TrueNAS. */
	async rollbackVersions(appName: string): Promise<string[]> {
		if (!this.#apps.some((a) => a.name === appName)) throw new Error(`No app named ${appName}`);
		const versions = await rpc(this.#requireClient(), 'app.rollback_versions', [appName]);
		return Array.isArray(versions) ? versions.map(String) : [];
	}

	#catalog: { at: number; entries: CatalogEntry[] } | null = null;

	/** The catalog's apps (cached for ten minutes; the box syncs the catalog itself). `installed` is from our own app list. */
	async catalog(): Promise<CatalogEntry[]> {
		if (!this.#catalog || Date.now() - this.#catalog.at > 10 * 60_000) {
			const raw = await rpc(this.#requireClient(), 'app.available', [[], { select: [...CATALOG_FIELDS], order_by: ['title'] }]);
			this.#catalog = { at: Date.now(), entries: toCatalogEntries(raw) };
		}
		const names = new Set(this.#apps.map((a) => String(a.name)));
		return this.#catalog.entries.map((e) => ({ ...e, installed: names.has(e.name) || e.installed }));
	}

	/** One catalog app with the settings schema of its newest version, read fresh. Only an app the catalog lists. */
	async catalogApp(train: string, name: string): Promise<CatalogDetails | null> {
		const listed = (await this.catalog()).some((e) => e.train === train && e.name === name);
		if (!listed) return null;
		const raw = await rpc(this.#requireClient(), 'catalog.get_app_details', [name, { train }]);
		return toCatalogDetails(raw, train);
	}

	installedAppNames(): string[] {
		return this.#apps.map((a) => String(a.name));
	}

	poolNames(): string[] {
		return this.#pools.map((p) => String(p.name));
	}

	/** For each host path: does it exist, is it a folder, and which dataset is it in. Paths must already be /mnt/<pool>/… */
	async pathFacts(paths: string[]): Promise<PathFacts[]> {
		const client = this.#requireClient();
		const out: PathFacts[] = [];
		for (const path of [...new Set(paths)].slice(0, 40)) {
			let exists = false;
			let isDirectory = false;
			try {
				const st = (await rpc(client, 'filesystem.stat', [path])) as unknown as Record<string, unknown>;
				exists = true;
				isDirectory = st.type === 'DIRECTORY';
			} catch {
				// no such path (or not readable): reported as missing
			}
			let dataset: string | null = null;
			const parts = path.slice('/mnt/'.length).split('/').filter(Boolean);
			const candidates = parts.map((_, i) => parts.slice(0, i + 1).join('/')).filter((c) => isDatasetName(c));
			if (exists && candidates.length) {
				const rows = (await rpc(client, 'pool.dataset.query', [
					[['id', 'in', candidates]],
					{ select: ['id'], extra: { flat: true, retrieve_user_props: false, properties: ['type'] } }
				])) as Array<{ id?: unknown }>;
				const ids = rows.map((r) => String(r.id));
				dataset = candidates.filter((c) => ids.includes(c)).at(-1) ?? null;
			}
			out.push({ path, exists, isDirectory, dataset });
		}
		return out;
	}

	async upgradeSummary(appName: string) {
		if (!this.#apps.some((a) => a.name === appName)) throw new Error(`No app named ${appName}`);
		return rpc(this.#requireClient(), 'app.upgrade_summary', upgradeSummaryQuery(appName));
	}

	/** Reads the alerts now (after Remora dismissed or restored one) and tells the browsers. */
	async refreshAlerts(): Promise<Alert[]> {
		await this.#loadAlerts();
		return this.#alerts;
	}

	#loadAlerts(): Promise<void> {
		return this.#guard('alerts', async () => {
			this.#alerts = (await rpc(this.#requireClient(), 'alert.list', alertsQuery())) as Alert[];
			this.#broadcast({ type: 'alerts', data: this.#alerts });
		});
	}

	#loadJobs(): Promise<void> {
		return this.#guard('jobs', async () => {
			const jobs = (await rpc(this.#jobsClient(), 'core.get_jobs', recentJobsQuery())) as Job[];
			this.#jobs.clear();
			const now = Date.now();
			for (const job of jobs) {
				if (job.transient) continue;
				// Finished jobs age from when they finished, so old ones don't fill the tray.
				const seenAt = isActiveJob(job.state) ? now : (toEpochMs(job.time_finished) ?? 0);
				this.#jobs.set(Number(job.id), { ...job, seenAt });
			}
			this.#broadcast({ type: 'jobs', data: this.#jobList() });
		});
	}

	#applyJobUpdate(update: CollectionUpdate): void {
		const id = Number(update.id ?? (update.fields as { id?: unknown } | undefined)?.id);
		if (!Number.isFinite(id)) return;
		if (update.msg === 'removed') {
			this.#jobs.delete(id);
			return;
		}
		const previous = this.#jobs.get(id) ?? {};
		// Project to JOB_FIELDS: job arguments can contain credentials and never go to the browser.
		const merged = project<Job>({ ...previous, ...((update.fields as Record<string, unknown>) ?? {}), id }, JOB_FIELDS);
		this.#opts.onJobUpdate?.(merged);
		// Internal housekeeping jobs (alert.process_alerts every minute, kerberos renewal, ...).
		if (merged.transient) {
			this.#jobs.delete(id);
			return;
		}
		this.#jobs.set(id, { ...merged, seenAt: Date.now() });
	}

	/** Active jobs first, then recently finished ones, newest first. */
	#jobList(): Job[] {
		const now = Date.now();
		const active = isActiveJob;
		for (const [id, job] of this.#jobs) {
			if (!active(job.state) && now - job.seenAt > FINISHED_JOB_TTL_MS) this.#jobs.delete(id);
		}
		return [...this.#jobs.values()]
			.sort((a, b) => Number(active(b.state)) - Number(active(a.state)) || Number(b.id) - Number(a.id))
			.slice(0, MAX_JOBS)
			.map(({ seenAt: _seenAt, ...job }) => job as Job);
	}

	#broadcast(message: LiveMessage): void {
		for (const listener of this.#listeners) {
			try {
				listener(message);
			} catch {
				this.#listeners.delete(listener);
			}
		}
	}
}

function lastSnapshot(task: SnapshotTask): string | null {
	const state = task.state as { last_snapshot?: unknown } | null | undefined;
	return typeof state?.last_snapshot === 'string' ? state.last_snapshot : null;
}
