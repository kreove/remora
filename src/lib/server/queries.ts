/**
 * The exact calls Remora makes, in one place. The hub, the datasets endpoint and the fixture
 * recorder all use these, so recorded fixtures match what the app asks for.
 */
import { APP_FIELDS, DATASET_DETAIL_FIELDS, DATASET_FIELDS, GROUP_FIELDS, JOB_FIELDS, NFS_FIELDS, POOL_FIELDS, SMB_FIELDS, SNAPSHOT_FIELDS, SNAPSHOT_TASK_FIELDS, USER_FIELDS } from '../api/fields.ts';
import type { Params } from '../api/types.ts';

export function poolQuery(): Params<'pool.query'> {
	return [[], { select: [...POOL_FIELDS], order_by: ['name'] }];
}

/** Running and waiting jobs plus the most recent finished ones, for the job tray. */
export function recentJobsQuery(): Params<'core.get_jobs'> {
	return [[], { select: [...JOB_FIELDS], order_by: ['-id'], limit: 50 }];
}

export function alertsQuery(): Params<'alert.list'> {
	return [];
}

/**
 * ZFS properties the middleware reads per dataset. Limiting these is what makes
 * pool.dataset.query fast: by default it reads every property of every dataset.
 */
export const DATASET_PROPERTIES = ['type', 'used', 'available', 'usedbysnapshots', 'compressratio', 'mountpoint', 'encryption'];

export interface DatasetPage {
	offset: number;
	limit: number;
	/** Case-insensitive substring match on the dataset name. */
	search?: string | undefined;
}

export const MAX_DATASET_PAGE = 500;

function escapeRegex(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * TrueNAS filters use Python regexes, matched from the start of the name (re.match), so a
 * substring search needs `.*` in front. `(?i)` makes the match case-insensitive.
 */
export function datasetFilters(search?: string): unknown[] {
	return search?.trim() ? [['name', '~', `(?i).*${escapeRegex(search.trim())}`]] : [];
}

const datasetExtra = { flat: true, retrieve_user_props: false, properties: DATASET_PROPERTIES };

export function datasetPageQuery(page: DatasetPage): Params<'pool.dataset.query'> {
	return [
		datasetFilters(page.search),
		{ select: [...DATASET_FIELDS], order_by: ['name'], offset: page.offset, limit: page.limit, extra: datasetExtra }
	];
}

/**
 * How many datasets match. `count: true` ignores the filters (it counts every dataset), so a
 * search lists the matching ids and counts those. Use with {@link datasetTotal}.
 */
export function datasetCountQuery(search?: string): Params<'pool.dataset.query'> {
	if (search?.trim()) return [datasetFilters(search), { select: ['id'], extra: datasetExtra }];
	return [[], { count: true, extra: datasetExtra }];
}

export function datasetTotal(result: unknown): number {
	return Array.isArray(result) ? result.length : Number(result) || 0;
}

/** Every dataset with the table's fields, for recording fixtures. */
export function allDatasetsQuery(): Params<'pool.dataset.query'> {
	return [[], { select: [...DATASET_FIELDS], order_by: ['name'], extra: datasetExtra }];
}

/** ZFS properties the editor reads for one dataset. */
export const DATASET_DETAIL_PROPERTIES = [
	'type',
	'used',
	'available',
	'mountpoint',
	'encryption',
	'quota',
	'refquota',
	'reservation',
	'refreservation',
	'compression',
	'atime',
	'readonly',
	'snapdir',
	'origin'
];

const datasetDetailExtra = { flat: true, retrieve_user_props: true, properties: DATASET_DETAIL_PROPERTIES };

/** One dataset with everything the editor shows. By exact id. */
export function datasetDetailQuery(name: string): Params<'pool.dataset.query'> {
	return [[['id', '=', name]], { select: [...DATASET_DETAIL_FIELDS], extra: datasetDetailExtra }];
}

/** The datasets below this one, any depth. Listed, not counted: `count: true` ignores the filter. */
export function datasetDescendantsQuery(name: string): Params<'pool.dataset.query'> {
	return [[['id', '^', `${name}/`]], { select: ['id'], extra: { flat: true, retrieve_user_props: false, properties: ['type'] } }];
}

export function smbSharesQuery(): Params<'sharing.smb.query'> {
	return [[], { select: [...SMB_FIELDS], order_by: ['name'] }];
}

export function nfsSharesQuery(): Params<'sharing.nfs.query'> {
	return [[], { select: [...NFS_FIELDS], order_by: ['path'] }];
}

/** Never `config` or `notes` (see APP_FIELDS). */
export function appsQuery(): Params<'app.query'> {
	return [[], { select: [...APP_FIELDS], order_by: ['name'] }];
}

export function upgradeSummaryQuery(appName: string): Params<'app.upgrade_summary'> {
	return [appName, { app_version: 'latest' }];
}

export function usersQuery(): Params<'user.query'> {
	// no order_by: sorted by the caller (group.query fails on order_by name)
	return [[], { select: [...USER_FIELDS] }];
}

export function groupsQuery(): Params<'group.query'> {
	return [[], { select: [...GROUP_FIELDS] }];
}

/** What editing a snapshot task would do to the snapshots that exist (a preview: nothing is changed). */
export function taskRetentionQuery(id: number, data: Record<string, unknown>): Params<'pool.snapshottask.update_will_change_retention_for'> {
	return [id, data] as never;
}

export function snapshotTasksQuery(): Params<'pool.snapshottask.query'> {
	return [[], { select: [...SNAPSHOT_TASK_FIELDS], order_by: ['dataset'] }];
}

/** ZFS properties read per snapshot. Reading all of them is several times slower. */
export const SNAPSHOT_PROPERTIES = ['creation', 'used', 'referenced', 'clones'];

/** Upper bound per dataset. TrueNAS refuses `extra.retention` without a limit (or an id filter). */
export const MAX_SNAPSHOTS_PER_DATASET = 5000;

/**
 * The snapshots of one dataset (not its children). Listing every snapshot on file03 (339)
 * takes about 13 s, one dataset's about 1 s, so the page asks for one dataset at a time.
 */
export function datasetSnapshotsQuery(dataset: string): Params<'pool.snapshot.query'> {
	return [
		[['dataset', '=', dataset]],
		{ select: [...SNAPSHOT_FIELDS], limit: MAX_SNAPSHOTS_PER_DATASET, extra: { properties: SNAPSHOT_PROPERTIES, retention: true } }
	];
}

/** Push events the hub keeps a subscription to. */
export const LIVE_EVENTS = [
	'alert.list',
	'core.get_jobs',
	'pool.query',
	'pool.dataset.query',
	'reporting.realtime',
	'sharing.smb.query',
	'sharing.nfs.query',
	'app.query',
	'pool.snapshottask.query',
	'pool.snapshot.query'
] as const;
