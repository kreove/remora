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

/** One dataset in the editor. `user_properties` holds the comment. */
export const DATASET_DETAIL_FIELDS = [
	'id',
	'name',
	'type',
	'encrypted',
	'locked',
	'used',
	'available',
	'mountpoint',
	'quota',
	'refquota',
	'reservation',
	'refreservation',
	'compression',
	'atime',
	'readonly',
	'snapdir',
	'recordsize',
	'sync',
	'copies',
	'exec',
	'encryption_algorithm',
	'encryption_root',
	'key_format',
	'key_loaded',
	'origin',
	'user_properties',
	// only a volume has them (a volume is thin when its reservation is 0: TrueNAS has no `sparse` to read)
	'volsize',
	'volblocksize'
] as const;

/**
 * Users, for the Users page (admins only). **Never** `unixhash`, `smbhash` or `password_history` (password hashes),
 * and not `sshpubkey` (not a secret, but long and not shown). Counts only for API keys and sudo commands.
 */
export const USER_FIELDS = [
	'id',
	'uid',
	'username',
	'full_name',
	'builtin',
	'local',
	'immutable',
	'locked',
	'smb',
	'shell',
	'home',
	'email',
	'group',
	'groups',
	'roles',
	'password_disabled',
	'password_change_required',
	'password_age',
	'last_password_change',
	'twofactor_auth_configured',
	'ssh_password_enabled',
	'sudo_commands',
	'sudo_commands_nopasswd',
	'api_keys'
] as const;

/** Groups, for the Users page. */
export const GROUP_FIELDS = ['id', 'gid', 'name', 'builtin', 'local', 'immutable', 'smb', 'roles', 'users', 'sudo_commands', 'sudo_commands_nopasswd'] as const;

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

/** Boot environments (nothing secret in them). */
export const BOOT_ENV_FIELDS = ['id', 'dataset', 'active', 'activated', 'created', 'used_bytes', 'keep', 'can_activate'] as const;

/** Periodic snapshot tasks. None of these is secret (`vmware_sync` is left out: unused here). */
export const SNAPSHOT_TASK_FIELDS = [
	'id',
	'dataset',
	'recursive',
	'exclude',
	'lifetime_value',
	'lifetime_unit',
	'naming_schema',
	'schedule',
	'enabled',
	'allow_empty',
	'state'
] as const;

/**
 * Snapshots of one dataset. `properties` holds only SNAPSHOT_PROPERTIES (plus user properties,
 * which TrueNAS always adds and the hub drops); `retention` says when a snapshot expires.
 */
export const SNAPSHOT_FIELDS = ['name', 'dataset', 'snapshot_name', 'properties', 'retention', 'holds'] as const;

/**
 * The ZFS page: everything about a pool including its vdev tree (`topology`), which the pool tiles leave out.
 */
export const ZFS_POOL_FIELDS = [...POOL_FIELDS, 'guid', 'path', 'expand', 'freeing', 'dedup_table_size', 'dedup_table_quota', 'autotrim', 'is_upgraded', 'topology'] as const;

/** Disks for the ZFS page. Never `serial`, `lunid`, `identifier` or `zfs_guid`: nothing that identifies a particular drive beyond its model and size. */
export const DISK_FIELDS = ['name', 'model', 'type', 'size', 'rotationrate', 'bus'] as const;

/**
 * iSCSI extents. Not `serial` (a device identifier) and not `vendor` or `product_id` (nothing the page needs). `naa` is what a client sees the
 * device as; it is not secret.
 */
export const ISCSI_EXTENT_FIELDS = ['id', 'name', 'type', 'disk', 'path', 'filesize', 'blocksize', 'ro', 'enabled', 'comment', 'naa', 'locked'] as const;

/** iSCSI CHAP credentials. **Never `secret` or `peersecret`**: TrueNAS returns them in clear and Remora has no use for them. */
export const ISCSI_AUTH_FIELDS = ['id', 'user', 'peeruser', 'tag', 'discovery_auth'] as const;

/** S3 buckets on the S3 page. */
export const S3_BUCKET_FIELDS = ['id', 'name', 'dataset', 'layout', 'enabled', 'locked', 'owner', 'grants', 'versioning', 'object_lock'] as const;

/** S3 access keys. TrueNAS never returns a secret from a query, and none is asked for. */
export const S3_KEY_FIELDS = ['id', 'name', 'username', 'access_key', 'enabled', 'status', 'expires_at', 'created_at', 'last_used_at', 'manage_buckets'] as const;

/**
 * NVMe-oF hosts. **Never `dhchap_key` or `dhchap_ctrl_key`** (the DH-HMAC-CHAP secrets, which TrueNAS returns in clear) and not the hash and group either: Remora has no use
 * for them. `nvmet.host_subsys.query` embeds the whole host object, so it is asked for one host at a time (filter `host.id`) and only for the subsystem's id (NVME_LINK_FIELDS).
 * **Selecting `host.id` makes TrueNAS 27 fail with a bare `'dhchap_dhgroup'` as soon as a link exists (seen on file02, 2026-12-16)**; filtering by it works.
 */
export const NVME_HOST_FIELDS = ['id', 'hostnqn'] as const;
export const NVME_LINK_FIELDS = ['id', 'subsys.id'] as const;
