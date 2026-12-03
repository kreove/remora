/**
 * Fields Remora selects from each query method (`select` in query options), shared by the
 * server (which asks for them) and the browser (whose types are narrowed to them).
 * Names are from the API docs of the pinned version and checked by the generated types.
 */

/** Pool tiles. Leaves out `topology`, which is large and not needed for usage and health. */
export const POOL_FIELDS = [
	'id',
	'name',
	'status',
	'healthy',
	'warning',
	'status_code',
	'status_detail',
	'size',
	'allocated',
	'free',
	'fragmentation',
	'scan'
] as const;

/**
 * Job tray. Never `arguments` or `credentials`: they can contain secrets. `transient` marks
 * internal housekeeping jobs (e.g. kerberos.wait_for_renewal, alert.process_alerts), which are hidden.
 */
export const JOB_FIELDS = ['id', 'method', 'description', 'state', 'progress', 'time_started', 'time_finished', 'error', 'transient'] as const;

/** Dataset table columns. ZFS properties come back as {parsed, rawvalue, value, source}. */
export const DATASET_FIELDS = [
	'id',
	'name',
	'pool',
	'type',
	'encrypted',
	'locked',
	'used',
	'available',
	'usedbysnapshots',
	'compressratio',
	'mountpoint'
] as const;

/** From system.info, for the header. */
export const SYSTEM_FIELDS = ['version', 'hostname', 'uptime_seconds', 'physmem', 'model', 'cores', 'ecc_memory'] as const;

/** SMB shares: every field (none is secret; `options` holds hosts allow/deny). */
export const SMB_FIELDS = [
	'id',
	'name',
	'path',
	'enabled',
	'comment',
	'readonly',
	'browsable',
	'purpose',
	'locked',
	'access_based_share_enumeration',
	'audit',
	'options'
] as const;

/** NFS shares: every field. */
export const NFS_FIELDS = [
	'id',
	'path',
	'aliases',
	'comment',
	'enabled',
	'locked',
	'ro',
	'networks',
	'hosts',
	'security',
	'maproot_user',
	'maproot_group',
	'mapall_user',
	'mapall_group',
	'expose_snapshots'
] as const;

/**
 * Apps. Never `config` (an app's settings: passwords, environment variables) or `notes`
 * (apps often put default credentials there). Push events are re-queried, not forwarded.
 */
export const APP_FIELDS = [
	'id',
	'name',
	'state',
	'version',
	'human_version',
	'latest_version',
	'upgrade_available',
	'image_updates_available',
	'custom_app',
	'portals',
	'metadata',
	'active_workloads'
] as const;
