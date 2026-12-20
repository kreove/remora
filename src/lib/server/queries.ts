/**
 * The exact calls Remora makes, in one place. The hub, the datasets endpoint and the fixture
 * recorder all use these, so recorded fixtures match what the app asks for.
 */
import { APP_FIELDS, BOOT_ENV_FIELDS, DATASET_DETAIL_FIELDS, DATASET_FIELDS, DISK_FIELDS, GROUP_FIELDS, ISCSI_AUTH_FIELDS, S3_BUCKET_FIELDS, S3_KEY_FIELDS, ISCSI_EXTENT_FIELDS, JOB_FIELDS, NFS_FIELDS, NVME_HOST_FIELDS, NVME_LINK_FIELDS, POOL_FIELDS, SMB_FIELDS, SNAPSHOT_FIELDS, SNAPSHOT_TASK_FIELDS, USER_FIELDS, ZFS_POOL_FIELDS } from '../api/fields.ts';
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
	'recordsize',
	'sync',
	'copies',
	'exec',
	'keyformat',
	'encryptionroot',
	'keystatus',
	'origin',
	'volsize',
	'volblocksize'
];

const datasetDetailExtra = { flat: true, retrieve_user_props: true, properties: DATASET_DETAIL_PROPERTIES };

/** One dataset with everything the editor shows. By exact id. */
export function datasetDetailQuery(name: string): Params<'pool.dataset.query'> {
	return [[['id', '=', name]], { select: [...DATASET_DETAIL_FIELDS], extra: datasetDetailExtra }];
}

/** One dataset's user or group quotas with what each owns. Only the fields shown: no object counts. */
export function datasetQuotasQuery(name: string, kind: 'USER' | 'GROUP'): Params<'pool.dataset.get_quota'> {
	return [name, kind, [], { select: ['quota_type', 'id', 'name', 'used_bytes', 'quota'], order_by: ['name'] }];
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

export function taskDeleteRetentionQuery(id: number): Params<'pool.snapshottask.delete_will_change_retention_for'> {
	return [id];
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
		{ select: [...SNAPSHOT_FIELDS], limit: MAX_SNAPSHOTS_PER_DATASET, extra: { properties: SNAPSHOT_PROPERTIES, retention: true, holds: true } }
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

/** The ZFS page: pools with their vdev trees. */
export function zfsPoolsQuery(): Params<'pool.query'> {
	// `is_upgraded` is only answered when asked for with extra (found on file03, 2026-12-17: a plain select leaves it out).
	return [[], { select: [...ZFS_POOL_FIELDS], order_by: ['name'], extra: { is_upgraded: true } }];
}

/** Disks TrueNAS says nothing uses (the create-pool form). The answer carries serial numbers; `toFreeDisks` keeps only name, size, type and model. */
export function unusedDisksQuery(): Params<'disk.details'> {
	return [{ type: 'UNUSED' }];
}

/** What update is on offer and under which train, read fresh before one is installed. */
export function updateVersionsQuery(): Params<'update.available_versions'> {
	return [];
}

/** One pool as the ZFS page reads it (id, state, scan, autotrim and the vdev tree with guids), read fresh before the pool is changed. */
export function poolEditQuery(name: string): Params<'pool.query'> {
	return [[['name', '=', name]], { select: [...ZFS_POOL_FIELDS] }];
}

/** Every pool's name and where its disks are, to check that a disk offered as free is in no pool. */
export function poolTopologyQuery(): Params<'pool.query'> {
	return [[], { select: ['name', 'topology'] }];
}

/** When each pool is scrubbed. */
export function scrubTasksQuery(): Params<'pool.scrub.query'> {
	return [[], {}];
}

/** A pool's id and state, read fresh before its scrub schedule is created or changed (the schedule refers to the pool by id). */
export function poolIdQuery(name: string): Params<'pool.query'> {
	return [[['name', '=', name]], { select: ['id', 'name', 'status'] }];
}

/** Which disk is which (model, size, type), without serial numbers. */
export function disksQuery(): Params<'disk.query'> {
	return [[], { select: [...DISK_FIELDS] }];
}

/**
 * One disk's identifier, for `pool.replace` only (it wants the identifier, not the device name; `pool.attach` and the topology calls take the name). The identifier
 * contains the serial number, so it is read on the server for that one call and never returned, logged or audited.
 */
export function diskIdentifierQuery(name: string): Params<'disk.query'> {
	return [[['name', '=', name]], { select: ['identifier'] }];
}

/** The root dataset's properties the ZFS page shows: what new datasets in the pool inherit, and where its space goes. */
export const ZFS_ROOT_PROPERTIES = [
	'compression',
	'compressratio',
	'recordsize',
	'atime',
	'sync',
	'deduplication',
	'checksum',
	'copies',
	'acltype',
	'aclmode',
	'xattr',
	'casesensitivity',
	'special_small_block_size',
	'readonly',
	'snapdir',
	'exec',
	'quota',
	'refquota',
	'reservation',
	'refreservation',
	'used',
	'available',
	'usedbydataset',
	'usedbychildren',
	'usedbysnapshots',
	'usedbyrefreservation'
] as const;

/** One pool's root dataset with those properties. By exact id (a pool's root dataset is named like the pool). */
export function poolRootQuery(pool: string): Params<'pool.dataset.query'> {
	return [[['id', '=', pool]], { select: ['id', ...ZFS_ROOT_PROPERTIES], extra: { flat: true, retrieve_user_props: false, properties: [...ZFS_ROOT_PROPERTIES] } }];
}

/** Which graphs the box has and, for per-device ones (interfaces, disks), which devices. */
export function reportingGraphsQuery(): Params<'reporting.netdata_graphs'> {
	return [];
}

/** The graph names Remora reads. An identifier names a device; for disks TrueNAS's identifier contains the serial number, which stays on the server. */
export type ReportingRequest = { name: 'cpu' | 'cputemp' | 'memory' | 'arcsize' | 'load' | 'uptime' | 'interface' | 'disk' | 'disktemp'; identifier?: string };

/** Averaged history for a range. `aggregate` adds the real min/mean/max over the range. */
export function reportingDataQuery(requests: readonly ReportingRequest[], unit: 'HOUR' | 'DAY' | 'WEEK' | 'MONTH' | 'YEAR'): Params<'reporting.netdata_get_data'> {
	return [requests.map((r) => ({ ...r })) as never, { unit, aggregate: true }];
}

/**
 * Interfaces for the Network page. `state.*` is asked for by sub-key so the MAC address that comes with it is not read at all.
 */
export function interfacesQuery(): Params<'interface.query'> {
	return [[], { select: ['id', 'name', 'type', 'description', 'mtu', 'aliases', 'ipv4_dhcp', 'ipv6_auto', 'vlan_parent_interface', 'vlan_tag', 'vlan_pcp', 'bridge_members', 'stp', 'enable_learning', 'lag_ports', 'lag_protocol', 'xmit_hash_policy', 'lacpdu_rate', 'state.link_state', 'state.active_media_subtype', 'state.mtu'] }];
}

/** The SSH connections to other servers, by sub-key. **Never** `attributes` as a whole or an SSH_KEY_PAIR's attributes (the private key): only the name, type and where a connection goes. */
export const KEYCHAIN_FIELDS = ['id', 'name', 'type', 'attributes.host', 'attributes.port', 'attributes.username'] as const;
export function sshConnectionsQuery(): Params<'keychaincredential.query'> {
	return [[['type', '=', 'SSH_CREDENTIALS']], { select: [...KEYCHAIN_FIELDS], order_by: ['name'] }];
}

/**
 * Cloud sync tasks, by field. **Never** `credentials` as a whole (`credentials.provider` holds the account's keys and tokens: only the credential's name and the provider's type are asked for, by sub-key),
 * `encryption_password`, `encryption_salt`, `pre_script`, `post_script`, `args`, or `attributes` as a whole (only the bucket and folder).
 */
export const CLOUDSYNC_FIELDS = [
	'id', 'description', 'path', 'direction', 'transfer_mode', 'enabled', 'schedule', 'locked', 'snapshot', 'follow_symlinks', 'filename_encryption', 'create_empty_src_dirs', 'transfers', 'include', 'exclude', 'bwlimit',
	'credentials.name', 'credentials.provider.type', 'attributes.bucket', 'attributes.folder',
	'job.id', 'job.state', 'job.progress', 'job.time_started', 'job.time_finished', 'job.error'
] as const;
export function cloudsyncQuery(): Params<'cloudsync.query'> {
	return [[], { select: [...CLOUDSYNC_FIELDS], order_by: ['description'] }];
}

/** Rsync tasks, by field. **Never** `extra` (arguments), `pre_script`, `post_script` or the SSH credential's attributes (its key pair): only its name, by sub-key. */
export const RSYNC_FIELDS = [
	'id', 'desc', 'path', 'user', 'mode', 'remotehost', 'remoteport', 'remotemodule', 'remotepath', 'direction', 'enabled', 'schedule', 'locked', 'archive', 'recursive', 'delete', 'compress', 'times',
	'preserveperm', 'preserveattr', 'delayupdates', 'ssh_credentials.name',
	'job.id', 'job.state', 'job.progress', 'job.time_started', 'job.time_finished', 'job.error'
] as const;
export function rsyncQuery(): Params<'rsynctask.query'> {
	return [[], { select: [...RSYNC_FIELDS], order_by: ['path'] }];
}

/**
 * The replication tasks, by field. **Never** `encryption_key`, `encryption_key_location`, `encryption_key_format`, `ssh_credentials` as a whole (its attributes hold the SSH key pair: only the
 * connection's name, host, port and user name are asked for, by sub-key) or the job as a whole (its arguments): only its id, state, progress and start time.
 */
export const REPLICATION_FIELDS = [
	'id', 'name', 'enabled', 'direction', 'transport', 'source_datasets', 'target_dataset', 'recursive', 'exclude', 'auto', 'schedule', 'restrict_schedule', 'only_matching_schedule',
	'periodic_snapshot_tasks', 'naming_schema', 'also_include_naming_schema', 'name_regex', 'retention_policy', 'lifetime_value', 'lifetime_unit', 'properties', 'replicate', 'readonly',
	'compression', 'speed_limit', 'retries', 'encryption', 'allow_from_scratch', 'hold_pending_snapshots', 'state', 'sudo',
	'ssh_credentials.name', 'ssh_credentials.attributes.host', 'ssh_credentials.attributes.port', 'ssh_credentials.attributes.username',
	'job.id', 'job.state', 'job.progress', 'job.time_started'
] as const;
export function replicationQuery(): Params<'replication.query'> {
	return [[], { select: [...REPLICATION_FIELDS], order_by: ['name'] }];
}

/**
 * The virtual machines: everything but `devices` (the display device holds a password) and `command_line_args`, `uuid`. A VM's status comes inside the query.
 */
export const VM_FIELDS = ['id', 'name', 'description', 'vcpus', 'cores', 'threads', 'memory', 'min_memory', 'autostart', 'bootloader', 'enable_secure_boot', 'trusted_platform_module', 'cpu_mode', 'cpu_model', 'machine_type', 'shutdown_timeout', 'time', 'cpuset', 'pin_vcpus', 'display_available', 'status'] as const;
/** One VM's devices (its display's port and bind address, for the console), by sub-key: never `attributes.password`. */
export function vmDevicesOfQuery(vmId: number): Params<'vm.device.query'> {
	return [[['vm', '=', vmId]], { select: [...VM_DEVICE_FIELDS] }];
}

/**
 * One VM's devices with **every attribute**, for the edit dialog's server side only: an update sends a device's attributes whole, so they have to be read whole.
 * A display's password comes back masked (`********`) and a NIC's MAC address is there too: this answer must never be returned, logged or audited as it is.
 */
export function vmDevicesRawQuery(vmId: number): Params<'vm.device.query'> {
	return [[['vm', '=', vmId]], {}];
}

/** The addresses a VM display may listen on. */
export const vmBindChoicesQuery = (): Params<'vm.device.bind_choices'> => [];

/** The host's PCI and USB devices a VM could be given, the USB controller types, and whether the host has an IOMMU (PCI passthrough needs one). */
export const vmPciChoicesQuery = (): Params<'vm.device.passthrough_device_choices'> => [];
export const vmUsbChoicesQuery = (): Params<'vm.device.usb_passthrough_choices'> => [];
export const vmUsbControllerChoicesQuery = (): Params<'vm.device.usb_controller_choices'> => [];
export const vmIommuQuery = (): Params<'vm.device.iommu_enabled'> => [];

/** The host bridges and interfaces a VM's network card may attach to. */
export const vmNicChoicesQuery = (): Params<'vm.device.nic_attach_choices'> => [];

export function vmsQuery(): Params<'vm.query'> {
	return [[], { select: [...VM_FIELDS], order_by: ['name'] }];
}

/**
 * The devices of every VM, by sub-key: **never `attributes.password`** (a display device's password) and no PCI or USB identifiers beyond the host address that is the point of a passthrough.
 */
export const VM_DEVICE_FIELDS = ['id', 'vm', 'order', 'attributes.dtype', 'attributes.path', 'attributes.type', 'attributes.boot', 'attributes.mac', 'attributes.nic_attach', 'attributes.pptdev', 'attributes.device', 'attributes.zvol_name', 'attributes.create_zvol', 'attributes.bind', 'attributes.port', 'attributes.web', 'attributes.web_port', 'attributes.resolution'] as const;
export function vmDevicesQuery(): Params<'vm.device.query'> {
	return [[], { select: [...VM_DEVICE_FIELDS], order_by: ['vm', 'order'] }];
}

/** The System settings page. `system.general.config` takes no parameters and holds nothing secret (the certificate is by name, the read key sees it masked). */
export const NTP_FIELDS = ['id', 'address', 'burst', 'iburst', 'prefer', 'minpoll', 'maxpoll', 'nts'] as const;
export function ntpServersQuery(): Params<'system.ntpserver.query'> {
	return [[], { select: [...NTP_FIELDS], order_by: ['address'] }];
}

/** The registries TrueNAS pulls images from. **Never `password`** (and the user name is masked by TrueNAS anyway). */
export const REGISTRY_FIELDS = ['id', 'name', 'description', 'uri', 'username'] as const;
export function appRegistriesQuery(): Params<'app.registry.query'> {
	return [[], { select: [...REGISTRY_FIELDS], order_by: ['name'] }];
}

/** The container images on the box: id, tags, size, age, whether an update exists. Repo digests and the author's comment stay on the box. */
export const IMAGE_FIELDS = ['id', 'repo_tags', 'size', 'created', 'dangling', 'update_available'] as const;
export function appImagesQuery(): Params<'app.image.query'> {
	return [[], { select: [...IMAGE_FIELDS] }];
}

/** Static routes: destination, gateway and the note. */
export function staticRoutesQuery(): Params<'staticroute.query'> {
	return [[], { select: ['id', 'destination', 'gateway', 'description'], order_by: ['id'] }];
}

/**
 * The network settings. The method takes no parameters, so everything comes back, `httpproxy` (which can hold a password) included:
 * `toSettings` picks the few fields shown and the rest goes no further than the server.
 */
export function networkSettingsQuery(): Params<'network.configuration.config'> {
	return [];
}

/** Certificates for the Network page: names, dates and key sizes, **never** `certificate`, `privatekey`, `chain_list` or the signing request. */
export const CERTIFICATE_FIELDS = ['id', 'name', 'cert_type', 'cert_type_CSR', 'common', 'san', 'from', 'until', 'expired', 'key_type', 'key_length', 'fingerprint', 'acme_uri', 'renew_days'] as const;
export function certificatesQuery(): Params<'certificate.query'> {
	return [[], { select: [...CERTIFICATE_FIELDS], order_by: ['name'] }];
}

/** The DNS authenticators TrueNAS holds, by id and name only: their settings hold a DNS provider's login, which Remora never reads. */
export function dnsAuthenticatorsQuery(): Params<'acme.dns.authenticator.query'> {
	return [[], { select: ['id', 'name'], order_by: ['name'] }];
}

/** Who is signed in over SMB. Never another level than this and the next: the others name the files people have open. */
export function smbSessionsQuery(): Params<'smb.status'> {
	return ['SESSIONS'];
}

/** Which shares each SMB session is connected to. */
export function smbShareConnectionsQuery(): Params<'smb.status'> {
	return ['SHARES'];
}

/** The global settings of the SMB and NFS services, and the addresses each may listen on (no parameters). */
export const sshConfigQuery = (): Params<'ssh.config'> => [];
export const sshBindifaceQuery = (): Params<'ssh.bindiface_choices'> => [];
export const upsConfigQuery = (): Params<'ups.config'> => [];
export const upsDriverChoicesQuery = (): Params<'ups.driver_choices'> => [];
export const upsPortChoicesQuery = (): Params<'ups.port_choices'> => [];
export const snmpConfigQuery = (): Params<'snmp.config'> => [];
/** One SMB share's own permission list (not the folder's ACL). */
export const smbShareAclQuery = (shareName: string): Params<'sharing.smb.getacl'> => [{ share_name: shareName }];
export const smbConfigQuery = (): Params<'smb.config'> => [];
export const nfsConfigQuery = (): Params<'nfs.config'> => [];
export const smbBindipQuery = (): Params<'smb.bindip_choices'> => [];
export const nfsBindipQuery = (): Params<'nfs.bindip_choices'> => [];

/** The boot pool's state: health, space, the last scan and its disks (the answer has the shape of a pool.query row). */
export function bootStateQuery(): Params<'boot.get_state'> {
	return [];
}

/** The boot environments (a handful of rows; sorted in code). */
export function bootEnvironmentsQuery(): Params<'boot.environment.query'> {
	return [[], { select: [...BOOT_ENV_FIELDS] }];
}

/** The services and whether they run and start at boot. `pids` and the rest are not needed. */
export function servicesQuery(): Params<'service.query'> {
	return [[], { select: ['id', 'service', 'enable', 'state'], order_by: ['service'] }];
}

/** One service's state and boot setting, read fresh before it is started, stopped or restarted. */
export function serviceStateQuery(service: string): Params<'service.query'> {
	return [[['service', '=', service]], { select: ['service', 'state', 'enable'] }];
}

/** One pool's name, state and latest scan, read fresh before a scrub is started or stopped. */
export function poolScanQuery(name: string): Params<'pool.query'> {
	return [[['name', '=', name]], { select: ['name', 'status', 'scan'] }];
}

/** One pool's id, state and whether newer ZFS features are on offer, read fresh before its features are upgraded. */
export function poolUpgradeQuery(name: string): Params<'pool.query'> {
	return [[['name', '=', name]], { select: ['id', 'name', 'status', 'is_upgraded'], extra: { is_upgraded: true } }];
}

/** The root datasets' space left, for the pool tiles and warnings: what can still be written, which is less than the pool's raw free space. */
export function poolRootsAvailableQuery(pools: readonly string[]): Params<'pool.dataset.query'> {
	return [[['id', 'in', [...pools]]], { select: ['id', 'available'], extra: { flat: true, retrieve_user_props: false, properties: ['available'] } }];
}

/** The space properties the Space page reads from every dataset. `used` = usedbydataset + usedbysnapshots + usedbychildren + usedbyrefreservation. */
export const SPACE_PROPERTIES = ['used', 'available', 'usedbydataset', 'usedbysnapshots', 'usedbychildren', 'usedbyrefreservation'] as const;

/** Every dataset and volume with its space figures (one call, about a second on file03). */
export function spaceDatasetsQuery(): Params<'pool.dataset.query'> {
	return [[], { select: ['id', 'name', 'pool', 'type', ...SPACE_PROPERTIES], order_by: ['name'], extra: { flat: true, retrieve_user_props: false, properties: [...SPACE_PROPERTIES] } }];
}

/**
 * Every dataset's quotas and what counts against them, with its user properties (they hold the quota warning levels), for the
 * notifier. `used` is what `quota` limits, `referenced` what `refquota` limits.
 */
export const QUOTA_PROPERTIES = ['quota', 'refquota', 'used', 'referenced'] as const;
export function quotaDatasetsQuery(): Params<'pool.dataset.query'> {
	return [[], { select: ['id', 'type', ...QUOTA_PROPERTIES, 'user_properties'], order_by: ['name'], extra: { flat: true, retrieve_user_props: true, properties: [...QUOTA_PROPERTIES] } }];
}

// --- iSCSI (the iSCSI page; reads only) ---------------------------------------------------------------------------------------

export const iscsiConfigQuery = (): Params<'iscsi.global.config'> => [];
export const iscsiSessionsQuery = (): Params<'iscsi.global.sessions'> => [];
export const iscsiTargetsQuery = (): Params<'iscsi.target.query'> => [[], { order_by: ['name'] }];
/** Without the extent's serial (see ISCSI_EXTENT_FIELDS). */
export const iscsiExtentsQuery = (): Params<'iscsi.extent.query'> => [[], { select: [...ISCSI_EXTENT_FIELDS], order_by: ['name'] }];
export const iscsiPortalsQuery = (): Params<'iscsi.portal.query'> => [[], { order_by: ['id'] }];
export const iscsiInitiatorsQuery = (): Params<'iscsi.initiator.query'> => [[], { order_by: ['id'] }];
/** **Never the secrets** (see ISCSI_AUTH_FIELDS). */
export const iscsiAuthQuery = (): Params<'iscsi.auth.query'> => [[], { select: [...ISCSI_AUTH_FIELDS], order_by: ['id'] }];
export const iscsiLinksQuery = (): Params<'iscsi.targetextent.query'> => [[], { order_by: ['id'] }];
export const iscsiDiskChoicesQuery = (): Params<'iscsi.extent.disk_choices'> => [];
export const iscsiListenChoicesQuery = (): Params<'iscsi.portal.listen_ip_choices'> => [];

// --- NVMe over fabrics (the NVMe-oF page; reads only) -------------------------------------------------------------------------

export const nvmeConfigQuery = (): Params<'nvmet.global.config'> => [];
export const nvmeSessionsQuery = (): Params<'nvmet.global.sessions'> => [];
export const nvmeSubsysQuery = (): Params<'nvmet.subsys.query'> => [[], { order_by: ['name'] }];
export const nvmeNamespacesQuery = (): Params<'nvmet.namespace.query'> => [[], { order_by: ['id'] }];
export const nvmePortsQuery = (): Params<'nvmet.port.query'> => [[], { order_by: ['id'] }];
/** **Never the DH-HMAC-CHAP keys** (see NVME_HOST_FIELDS). */
export const nvmeHostsQuery = (): Params<'nvmet.host.query'> => [[], { select: [...NVME_HOST_FIELDS], order_by: ['id'] }];
/** A port's link to a subsystem carries no secret. */
export const nvmePortLinksQuery = (): Params<'nvmet.port_subsys.query'> => [[], { order_by: ['id'] }];
/**
 * The host's link embeds the whole host (with its keys), so it is asked for one host at a time and only for the subsystem's id (see NVME_LINK_FIELDS):
 * the host is the one filtered on. Selecting `host.id` fails on TrueNAS 27 once a link exists.
 */
export const nvmeHostLinksQuery = (hostId: number): Params<'nvmet.host_subsys.query'> => [[['host.id', '=', hostId]], { select: [...NVME_LINK_FIELDS], order_by: ['id'] }];
export const nvmeAddressChoicesQuery = (): Params<'nvmet.port.transport_address_choices'> => ['TCP'];

/** The S3 page: the service's settings, the buckets and the access keys (never a secret), and the addresses a listener may use. */
export const s3ConfigQuery = (): Params<'s3.config'> => [];
export const s3BucketsQuery = (): Params<'sharing.s3.query'> => [[], { select: [...S3_BUCKET_FIELDS], order_by: ['name'] }];
export const s3KeysQuery = (): Params<'s3.accesskey.query'> => [[], { select: [...S3_KEY_FIELDS], order_by: ['id'] }];
export const s3AddressChoicesQuery = (): Params<'s3.bindip_choices'> => [];
/** Which of these datasets exist (before a bucket is made on one, or in one). */
export const datasetsNamedQuery = (names: string[]): Params<'pool.dataset.query'> => [[['id', 'in', names]], { select: ['id', 'type', 'locked'], extra: { flat: true, retrieve_user_props: false, properties: ['type'] } }];
