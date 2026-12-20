/**
 * Every call that leaves the proxy is checked against one of two explicit lists, before
 * anything is sent to TrueNAS:
 *
 * - READ_METHODS, the only methods the read connection (read-only API key) may call.
 * - WRITE_METHODS, the only methods the write connection (scoped write key) may call.
 *   Each is named individually; there are no wildcards. A method is added here only
 *   together with the feature that needs it, after checking its effect on the pinned
 *   API version.
 *
 * The write connection cannot read and the read connection cannot write, so a bug in
 * one feature cannot turn a read into a change.
 */

export const READ_METHODS: ReadonlySet<string> = new Set([
	// session
	'auth.login_with_api_key',
	'auth.me',
	'core.ping',
	'core.subscribe',
	'core.unsubscribe',
	// schema, for type generation
	'core.get_methods',
	// data
	'system.info',
	'alert.list',
	// per-user and per-group quotas of one dataset (names and bytes; no file names)
	'pool.dataset.get_quota',
	'core.get_jobs',
	'pool.query',
	'pool.dataset.query',
	// the dataset editor: what uses a dataset, and how many snapshots it has
	'pool.dataset.attachments',
	'pool.dataset.snapshot_count',
	// the Files page's permissions dialog: one path's type, owner, mode and whether it has an ACL
	'filesystem.stat',
	// the iSCSI file-extent form's folder picker: only ever asked for DIRECTORY entries' names, below /mnt, never file names (see iscsi-browse.ts)
	'filesystem.listdir',
	// ... and the ACL editor reads one path's ACL (never `simplified`/`resolve_ids` expansions beyond what it shows)
	'filesystem.getacl',
	// shares (phase 2)
	'sharing.smb.query',
	'sharing.nfs.query',
	// the share-level permissions of one SMB share (the "Share permissions" list; read role SHARING_SMB_READ)
	'sharing.smb.getacl',
	// apps (phase 2)
	'app.query',
	// snapshots (phase 2): periodic snapshot tasks, and one dataset's snapshots at a time
	'pool.snapshottask.query',
	'pool.snapshot.query',
	'app.upgrade_summary',
	// rolling an app back: the older versions it could go to (a plain list of version names)
	'app.rollback_versions',
	// installing from the catalog: the list of available apps and one app's details (including its settings schema)
	'app.available',
	'catalog.get_app_details',
	// the Apps settings page: the Docker service (status, pool, address pools, mirrors), the catalog's trains, the images on the box, the registries (never selecting a password: REGISTRY_FIELDS) and the space left
	'docker.config',
	'docker.status',
	// the Boot environments page: the environments TrueNAS keeps on the boot pool (name, dataset, which runs now and which boots next, created, size, keep flag); nothing secret
	'boot.environment.query',
	// ... and the boot pool itself (health, space, last scan, its disks): boot.get_state (role READONLY_ADMIN)
	'boot.get_state',
	// the Directory services page: whether TrueNAS is bound to a directory and in what state, and the settings of the binding (the answer also carries the bind credential, which
	// directory.ts never passes on: `toDirectory` picks fields, a test checks no password can come out)
	'directoryservices.status',
	'directoryservices.config',
	'app.available_space',
	'app.image.query',
	'app.registry.query',
	'catalog.config',
	// the System settings page: time zone, keyboard, web interface access, directory logins, NTP servers and the choices for them (no secrets in any of them)
	// the SSH connections (replicate to another server): selected by sub-key and **never** the key pair or its private key, only the name, type and where it goes.
	'keychaincredential.query',
	// the Cloud sync and Rsync page (read-only first draft). Both are selected by field and **never** for a cloud login (`credentials.provider`: keys and tokens), `encryption_password`,
	// `encryption_salt`, `pre_script`, `post_script`, `args`, `extra` or an SSH key pair; every write and `*.sync|run|abort|restore`, `cloudsync.credentials.*`, `cloudsync.list_*` stay unlisted.
	'cloudsync.query',
	'rsynctask.query',
	// the Replication page (read-only first draft). `replication.query` is selected by field and **never** for `encryption_key`, `encryption_key_location`, `encryption_key_format`,
	// `ssh_credentials` as a whole (it holds the SSH key pair) or the job's arguments; every write (`replication.create|update|delete|run|run_onetime|restore`, the keychain credential methods,
	// `replication.config.update`) stays unlisted.
	'replication.query',
	'replication.config.config',
	// the Virtual machines page (read-only first draft): the VMs, their devices and the host's capacity. `vm.query` is never asked for `devices` (a display device holds its password), and
	// `vm.device.query` is selected by sub-key and never for `attributes.password`; `vm.get_display_devices`, `vm.get_console`, `vm.get_display_web_uri` and `vm.log_file_*` stay unlisted.
	'vm.query',
	'vm.device.query',
	'vm.supports_virtualization',
	'vm.virtualization_details',
	'vm.get_available_memory',
	'vm.get_memory_usage',
	'vm.maximum_supported_vcpus',
	'vm.device.nic_attach_choices',
	'vm.device.bind_choices',
	// the PCI and USB devices a VM could be given (Virtual machine edit: add and remove PCI and USB passthrough devices); reads only, nothing here changes a device.
	'vm.device.passthrough_device_choices',
	'vm.device.usb_passthrough_choices',
	'vm.device.usb_controller_choices',
	'vm.device.iommu_enabled',
	'system.general.config',
	'system.general.timezone_choices',
	'system.general.kbdmap_choices',
	'system.general.ui_address_choices',
	'system.general.ui_v6address_choices',
	'system.ntpserver.query',
	'catalog.trains',
	// editing a periodic snapshot task: what would the change do to snapshots that already exist? (a preview, changes nothing)
	'pool.snapshottask.update_will_change_retention_for',
	'pool.snapshottask.delete_will_change_retention_for',
	// the ZFS page (read-only): when each pool is scrubbed, which disk is which (model, size, type: never serial numbers, see DISK_FIELDS) and how warm they are
	'pool.scrub.query',
	'disk.query',
	'disk.temperatures',
	// the create-pool form: which disks are free to use (type UNUSED). disk.query's own `pool` field is null for every disk on file03, so it can't tell.
	'disk.details',
	'pool.validate_name',
	// the Monitoring page (reporting): which graphs exist, and their history (CPU, memory, network, disk, ARC, temperatures)
	'reporting.netdata_graphs',
	'reporting.netdata_get_data',
	// the System page (read-only): which services run, TrueNAS's update status and settings, how many NFS clients are connected
	'service.query',
	'update.status',
	'update.config',
	'update.available_versions',
	'nfs.client_count',
	'nfs.get_nfs3_clients',
	'nfs.get_nfs4_clients',
	// Asked for SESSIONS and SHARES only (queries.ts): its other levels name the files people have open.
	'smb.status',
	'certificate.query',
	'certificate.acme_server_choices',
	'acme.dns.authenticator.query',
	'interface.query',
	'network.configuration.config',
	'staticroute.query',
	// what staging an interface change would do, and which addresses are taken (read key, NETWORK_INTERFACE_READ)
	'interface.network_config_to_be_removed',
	'interface.ip_in_use',
	// the iSCSI page (read-only for everyone): targets, extents, portals, initiator groups, who is connected. iscsi.auth.query is only ever asked
	// for id, user, peeruser, tag and discovery_auth (ISCSI_AUTH_FIELDS): never `secret` or `peersecret`. The extent's `serial` is not selected either.
	'iscsi.global.config',
	'iscsi.global.sessions',
	'iscsi.target.query',
	'iscsi.extent.query',
	'iscsi.portal.query',
	'iscsi.initiator.query',
	'iscsi.auth.query',
	'iscsi.targetextent.query',
	// the forms: which zvols can become an extent and which addresses a portal can listen on
	'iscsi.extent.disk_choices',
	'iscsi.portal.listen_ip_choices',
	// the NVMe over fabrics page (read-only for everyone): subsystems, namespaces, ports, allowed hosts, who is connected. nvmet.host.query is only ever asked
	// for id and hostnqn, and nvmet.host_subsys.query for the ids (NVME_HOST_FIELDS, NVME_LINK_FIELDS): never the DH-HMAC-CHAP keys, which both would otherwise return.
	'nvmet.global.config',
	'nvmet.global.sessions',
	'nvmet.subsys.query',
	'nvmet.namespace.query',
	'nvmet.port.query',
	'nvmet.host.query',
	'nvmet.port_subsys.query',
	'nvmet.host_subsys.query',
	'nvmet.port.transport_address_choices',
	// the S3 page (read-only for everyone): the S3 service's settings, the buckets, the access keys (never a secret: see S3_KEY_FIELDS) and the addresses it
	// can listen on. TrueNAS returns a secret only from s3.accesskey.create and a rotating update, never from a query.
	// the SMB and NFS service settings page: the global settings of the two services and the addresses they may listen on (picked field by field in share-settings.ts: never `smb_options`, the SID)
	'smb.config',
	'smb.bindip_choices',
	'nfs.config',
	'nfs.bindip_choices',
	// the SSH service settings (picked field by field in ssh-settings.ts: ssh.config also holds the host's private keys, which are never passed on)
	'ssh.config',
	'ssh.bindiface_choices',
	// the UPS and SNMP service settings (picked field by field in ups-settings.ts and snmp-settings.ts: `ups.config` returns the monitor password and `snmp.config` the community string and the SNMPv3 secrets, none of which is passed on)
	'ups.config',
	'ups.driver_choices',
	'ups.port_choices',
	'snmp.config',
	's3.config',
	's3.bindip_choices',
	's3.accesskey.query',
	'sharing.s3.query',
	// the Users page (admins only): local and directory accounts, never their password hashes (see USER_FIELDS)
	'user.query',
	'group.query'
]);

export interface WriteMethod {
	/** The middleware runs it as a job: the call returns a job id, progress arrives as job events. */
	job: boolean;
	/** For the audit log and confirmations, e.g. "delete SMB share". */
	action: string;
}

const WRITES = {
	'sharing.smb.create': { job: false, action: 'create SMB share' },
	// SMB and NFS service settings (user's request 2026-12-19; roles SHARING_SMB_WRITE and SHARING_NFS_WRITE): one object parameter with only the fields that differ, in the shapes share-settings.ts builds. Never
	// ntlmv1_auth, smb_options, admin_group, the guest account, masks, aliases, syslog, debug, or for NFS the nfsd count, allow_nonroot, Kerberos, the NFSv4 domain, logging and RDMA.
	// SSH service settings (user's request 2026-12-19; role SSH_WRITE): one object parameter with only the fields that differ. Never the host keys, the free-text options, Kerberos, the password-login groups, weak ciphers or SFTP logging.
	'ssh.update': { job: false, action: 'change the SSH service settings' },
	// UPS and SNMP service settings (user's request 2026-12-20; role SYSTEM_GENERAL_WRITE): one object parameter with only the fields that differ. Never the UPS shutdown command, the free-text UPS
	// and SNMP options or the extra UPS users; the monitor password, the community string and the SNMPv3 secrets are write-only and redacted.
	'ups.update': { job: false, action: 'change the UPS service settings' },
	'snmp.update': { job: false, action: 'change the SNMP service settings' },
	'smb.update': { job: false, action: 'change the SMB service settings' },
	'nfs.update': { job: false, action: 'change the NFS service settings' },
	'sharing.smb.update': { job: false, action: 'change SMB share' },
	'sharing.smb.delete': { job: false, action: 'delete SMB share' },
	// the share-level permissions (user's request 2026-12-20: "build the SMB share permissions"); role SHARING_SMB_WRITE; sent as {share_name, share_acl} and nothing else
	'sharing.smb.setacl': { job: false, action: 'change SMB share permissions' },
	'sharing.nfs.create': { job: false, action: 'create NFS share' },
	'sharing.nfs.update': { job: false, action: 'change NFS share' },
	'sharing.nfs.delete': { job: false, action: 'delete NFS share' },
	'app.start': { job: true, action: 'start app' },
	'app.stop': { job: true, action: 'stop app' },
	'app.upgrade': { job: true, action: 'upgrade app' },
	// More app control (user's OK 2026-12-06: restart, refresh images, roll back, delete; key role APPS_WRITE, which also allows
	// update (the config), convert_to_custom, registry.* and image.*: none of those are listed; app.create is, below). Restart/rollback/delete never send values;
	// delete never sends force_remove_custom_app or force_remove_ix_volumes (see apps.ts).
	'app.redeploy': { job: true, action: 'restart app' },
	'app.pull_images': { job: true, action: 'update app images' },
	'app.rollback': { job: true, action: 'roll back app' },
	'app.delete': { job: true, action: 'delete app' },
	// Install from the catalog (user's OK 2026-12-06, same role): only ever sent with catalog_app, train, an exact version and the
	// form's values (never custom_app or a compose file), after the values were checked against the app's own schema and the
	// host-path and risk rules in catalog-writes.ts. The values can hold passwords: they never reach the audit log.
	'app.create': { job: true, action: 'install app' },
	// Snapshots (user's OK 2026-12-04; key roles SNAPSHOT_WRITE + SNAPSHOT_DELETE).
	'pool.snapshot.create': { job: false, action: 'create snapshot' },
	'pool.snapshot.delete': { job: false, action: 'delete snapshot' },
	// Rollback (user's OK 2026-12-05, same role): it destroys everything written since the snapshot. Only ever
	// sent with the snapshot's name and no options (no recursive, recursive_clones, recursive_rollback or
	// force), and only for a dataset's newest snapshot (see snapshot-writes.ts).
	'pool.snapshot.rollback': { job: false, action: 'roll back to snapshot' },
	// Clone (user's OK 2026-12-05, same role): a new dataset from a snapshot, in the same pool. Only ever sent
	// with the snapshot and the new dataset's name, never dataset_properties (see snapshot-writes.ts). promote
	// (pool.dataset.promote, below) is listed since 2026-12-15.
	'pool.snapshot.clone': { job: false, action: 'clone snapshot' },
	// Hold, release and rename a snapshot (user's OK 2026-12-15, same role). hold and release are only ever [name, {recursive: false}]; release only for a
	// snapshot whose one hold is the 'truenas' tag (TrueNAS releases every tag, including a replication's). rename is zfs.resource.snapshot.rename (TrueNAS 27 refuses
	// pool.snapshot.rename) and only ever [{current_name, new_name}], never recursive, never for a snapshot a periodic task made or one held by something else
	// (see snapshot-keep-writes.ts).
	'pool.snapshot.hold': { job: false, action: 'hold snapshot' },
	'pool.snapshot.release': { job: false, action: 'release snapshot' },
	'zfs.resource.snapshot.rename': { job: false, action: 'rename snapshot' },
	// Periodic snapshot tasks (user's OK 2026-12-06: create and edit; 2026-12-07: delete; key role SNAPSHOT_TASK_WRITE, which would also
	// allow run: not listed). An edit can change when snapshots are removed, so snapshot-task-writes.ts keeps existing removal dates
	// fixed unless TrueNAS has said what would change and the caller accepted it.
	'pool.snapshottask.create': { job: false, action: 'create snapshot task' },
	'pool.snapshottask.update': { job: false, action: 'change snapshot task' },
	// Delete sends only the task id and fixate_removal_date (default true: existing snapshots keep their removal dates). It deletes
	// no snapshot itself (see snapshot-task-writes.ts).
	'pool.snapshottask.delete': { job: false, action: 'delete snapshot task' },
	// Accounts (user's OK 2026-12-05: create, edit, delete users; key role ACCOUNT_WRITE, which would also allow group.*,
	// privilege.* and user shell/ssh/sudo/API-key changes: none of those are listed, and user-writes.ts never sends them).
	// Only login-less sharing accounts are ever touched (no roles, sudo, shell or SSH). Passwords never reach the audit log.
	'user.create': { job: false, action: 'create user' },
	'user.update': { job: false, action: 'change user' },
	'user.delete': { job: false, action: 'delete user' },
	// Groups (user's OK 2026-12-05, same role): only plain sharing groups, members and the SMB flag (see group-writes.ts).
	// Never sudo commands, roles (privilege.*), or delete_users.
	'group.create': { job: false, action: 'create group' },
	'group.update': { job: false, action: 'change group' },
	'group.delete': { job: false, action: 'delete group' },
	// Datasets (user's OK 2026-12-04: edit, create, delete; key roles DATASET_WRITE + DATASET_DELETE).
	// DATASET_WRITE also allows rename, set_quota, change_key, promote and more: none of those are listed.
	'pool.dataset.create': { job: false, action: 'create dataset' },
	'pool.dataset.update': { job: false, action: 'change dataset' },
	'pool.dataset.delete': { job: false, action: 'delete dataset' },
	// Rename or move a filesystem, and promote a clone (user's OK 2026-12-15, same role). rename is only ever [name, {new_name, force: true}] (TrueNAS 27 refuses
	// a rename without force and checks nothing itself), never recursive, and only after Remora checked that nothing uses the dataset. promote is only ever [name], for a
	// clone (see dataset-move-writes.ts). change_key and the other key methods stay unlisted.
	// Lock and unlock an encrypted dataset (user's OK 2026-12-16, same role). lock is only ever [name, {force_umount: false}], unlock only [name, {datasets: [{name, passphrase}]}]
	// (no recursive, no force, no key file, no hex key), both jobs, only for a passphrase encryption root (encryption-writes.ts). Encrypting a new dataset is pool.dataset.create.
	'pool.dataset.lock': { job: true, action: 'lock dataset' },
	'pool.dataset.unlock': { job: true, action: 'unlock dataset' },
	'pool.dataset.rename': { job: false, action: 'rename dataset' },
	'pool.dataset.promote': { job: false, action: 'promote clone' },
	// Hide an alert and show it again (user's OK 2026-12-15). Only [uuid]; ALERT_LIST_WRITE allows nothing else, and alert policies and services stay unlisted.
	// One user or group quota per call, USER or GROUP only (user's OK 2026-12-15); the dataset's own quota stays pool.dataset.update, object quotas are never sent.
	'pool.dataset.set_quota': { job: false, action: 'set user or group quota' },
	'alert.dismiss': { job: false, action: 'dismiss alert' },
	'alert.restore': { job: false, action: 'restore alert' },
	// File permissions (user's OK 2026-12-05; key role FILESYSTEM_ATTRS_WRITE, which would also allow setacl,
	// acltemplate changes and set_zfs_attributes: none of those are listed). Both run as jobs.
	'filesystem.setperm': { job: true, action: 'change file permissions' },
	'filesystem.chown': { job: true, action: 'change file owner' },
	// ACLs (user's OK 2026-12-05, same role). setacl is only ever sent the ACL's own type, never with stripacl
	// or traverse, and never with an owner (see file-acl.ts). acltemplate changes and set_zfs_attributes stay unlisted.
	'filesystem.setacl': { job: true, action: 'change file ACL' },
	// Scrub (user's OK 2026-12-07; key role POOL_WRITE, the only role TrueNAS accepts for it: it would also allow pool create, export,
	// destroy and disk replace/remove/detach, none of which is listed). Only ever [pool name, "START" | "STOP"], never PAUSE, on a
	// pool just read from TrueNAS (see scrub-writes.ts). A started scrub is one long job.
	'pool.scrub.scrub': { job: true, action: 'start or stop scrub' },
	// A pool's scrub schedule (user's OK 2026-12-07: create, edit and switch off; the same POOL_WRITE role, though TrueNAS also has the
	// narrower POOL_SCRUB_WRITE for exactly these). Sent only for a pool read fresh, with a schedule that passed the cron checks (see
	// scrub-schedule-writes.ts). pool.scrub.delete stays unlisted: switching a schedule off does the same job without losing it.
	'pool.scrub.create': { job: false, action: 'create scrub schedule' },
	'pool.scrub.update': { job: false, action: 'change scrub schedule' },
	// Creating a pool (user's OK 2026-12-10: data groups only, free disks only, no encryption; the same POOL_WRITE role). **It erases the disks it
	// uses.** Sent only as [{name, topology: {data: [...]}, encryption: false}] for disks read fresh and found free (pool-create.ts). A job.
	'pool.create': { job: true, action: 'create pool' },
	// Changing an existing pool (user's OK 2026-12-10: add a group, add or remove a log, cache or spare disk, replace a disk, offline/online, attach/detach on a
	// mirror, automatic TRIM; same POOL_WRITE role). Each is sent for a pool read fresh and only in the shapes pool-edit.ts builds: pool.update only as
	// [id, {topology: {data | log | cache | spares}}] or [id, {autotrim}], pool.replace [id, {label, disk}], pool.attach [id, {target_vdev, new_disk}],
	// pool.detach / pool.offline / pool.online / pool.remove [id, {label}] (never wipe, force or allow_duplicate_serials; remove only a log, cache or spare device).
	// pool.export, pool.expand, pool.import_pool, boot.scrub and disk.wipe stay unlisted.
	'pool.update': { job: true, action: 'change pool' },
	// Upgrading a pool's feature flags (user's request 2026-12-17): pool.upgrade [id] only, for a pool read fresh that has newer features on offer (pool-upgrade.ts).
	// **One way: an upgraded pool can't be imported by an older TrueNAS.** Not a job. Same POOL_WRITE role.
	'pool.upgrade': { job: false, action: 'upgrade pool features' },
	'pool.replace': { job: true, action: 'replace disk' },
	'pool.attach': { job: true, action: 'attach disk to mirror' },
	'pool.remove': { job: true, action: 'remove pool device' },
	'pool.detach': { job: false, action: 'detach disk from mirror' },
	'pool.offline': { job: false, action: 'take disk offline' },
	'pool.online': { job: false, action: 'bring disk online' },
	// Service control (user's OK 2026-12-07; the key's SHARING_SMB_WRITE and SHARING_NFS_WRITE already allow these, for any service: service-writes.ts
	// limits them to a service the box lists, read fresh; since 2026-12-16 that is every service: "allow to start and stop all services, and to turn on at boot", role SERVICE_WRITE on TrueNAS 27). service.update is listed too (user's OK 2026-12-10), only ever [service, {enable}] (service-writes.ts); reload and service.control stay out.
	'service.start': { job: false, action: 'start service' },
	'service.stop': { job: false, action: 'stop service' },
	'service.restart': { job: false, action: 'restart service' },
	'service.update': { job: false, action: 'change whether a service starts at boot' },
	// iSCSI (user's OK 2026-12-11: create, edit and delete targets, extents, the links between them, portals, initiator groups and CHAP credentials; role
	// SHARING_ISCSI_WRITE, which also allows iscsi.global.update (base name, port, iSNS): not listed). Each is sent only in the shapes iscsi-writes.ts builds,
	// for objects read fresh: deletes carry only the id (never `force`, and an extent delete never `remove`, so no zvol or file is ever deleted), an extent is
	// created only from an offered zvol or a new file, never with a serial, vendor or product id, and CHAP secrets are sent once and never audited. A change that
	// would cut a connected client off needs `acceptDisconnect`. service.start/stop/restart/update are listed above and now also take `iscsitarget`.
	'iscsi.target.create': { job: false, action: 'create iSCSI target' },
	'iscsi.target.update': { job: false, action: 'change iSCSI target' },
	'iscsi.target.delete': { job: false, action: 'delete iSCSI target' },
	'iscsi.extent.create': { job: false, action: 'create iSCSI extent' },
	'iscsi.extent.update': { job: false, action: 'change iSCSI extent' },
	'iscsi.extent.delete': { job: false, action: 'delete iSCSI extent' },
	'iscsi.targetextent.create': { job: false, action: 'add iSCSI LUN' },
	'iscsi.targetextent.delete': { job: false, action: 'remove iSCSI LUN' },
	'iscsi.portal.create': { job: false, action: 'create iSCSI portal' },
	'iscsi.portal.update': { job: false, action: 'change iSCSI portal' },
	'iscsi.portal.delete': { job: false, action: 'delete iSCSI portal' },
	'iscsi.initiator.create': { job: false, action: 'create iSCSI initiator group' },
	'iscsi.initiator.update': { job: false, action: 'change iSCSI initiator group' },
	'iscsi.initiator.delete': { job: false, action: 'delete iSCSI initiator group' },
	'iscsi.auth.create': { job: false, action: 'create iSCSI CHAP credential' },
	'iscsi.auth.update': { job: false, action: 'change iSCSI CHAP credential' },
	'iscsi.auth.delete': { job: false, action: 'delete iSCSI CHAP credential' },
	// NVMe over fabrics (user's OK 2026-12-11: create, edit and delete subsystems, namespaces, TCP ports, host NQNs and the links between them; role
	// SHARING_NVME_TARGET_WRITE, which also allows nvmet.global.update (base NQN, RDMA, ANA, kernel backend): not listed). Each is sent only in the shapes
	// nvmeof-writes.ts builds, for objects read fresh: deletes carry only the id (never `force`, and a namespace delete never `remove`, so no zvol or file is
	// ever deleted), a namespace is made only from an offered zvol or a new file, hosts are created with their NQN only (no DH-HMAC-CHAP key is ever sent or
	// read), ports are TCP only. A change that would cut a connected host off needs `acceptDisconnect`. service.start/stop/restart/update also take `nvmet`.
	'nvmet.subsys.create': { job: false, action: 'create NVMe-oF subsystem' },
	'nvmet.subsys.update': { job: false, action: 'change NVMe-oF subsystem' },
	'nvmet.subsys.delete': { job: false, action: 'delete NVMe-oF subsystem' },
	'nvmet.namespace.create': { job: false, action: 'create NVMe-oF namespace' },
	'nvmet.namespace.update': { job: false, action: 'change NVMe-oF namespace' },
	'nvmet.namespace.delete': { job: false, action: 'delete NVMe-oF namespace' },
	'nvmet.port.create': { job: false, action: 'create NVMe-oF port' },
	'nvmet.port.update': { job: false, action: 'change NVMe-oF port' },
	'nvmet.port.delete': { job: false, action: 'delete NVMe-oF port' },
	'nvmet.host.create': { job: false, action: 'create NVMe-oF host' },
	'nvmet.host.delete': { job: false, action: 'delete NVMe-oF host' },
	'nvmet.host_subsys.create': { job: false, action: 'allow NVMe-oF host on a subsystem' },
	'nvmet.host_subsys.delete': { job: false, action: 'remove NVMe-oF host from a subsystem' },
	'nvmet.port_subsys.create': { job: false, action: 'offer NVMe-oF subsystem on a port' },
	'nvmet.port_subsys.delete': { job: false, action: 'take NVMe-oF subsystem off a port' },
	// TrueNAS 27's own S3 (user's OK 2026-12-15: buckets, access keys, the service's listen settings; role SHARING_S3_WRITE, which also allows
	// sharing.s3.recover and force_disable_versioning: not listed). Each is sent only in the shapes s3-writes.ts builds, for objects read fresh: a bucket delete
	// carries only the id (TrueNAS keeps the dataset and objects), keys are made only for ordinary accounts and TrueNAS generates the secret (returned to the
	// browser once, never kept), s3.update only as {listeners, certificate, region}. service.start/stop/restart/update also take `s3`.
	'sharing.s3.create': { job: false, action: 'create S3 bucket' },
	'sharing.s3.update': { job: false, action: 'change S3 bucket' },
	'sharing.s3.delete': { job: false, action: 'remove S3 bucket' },
	's3.accesskey.create': { job: false, action: 'create S3 access key' },
	's3.accesskey.update': { job: false, action: 'change S3 access key' },
	's3.accesskey.delete': { job: false, action: 'delete S3 access key' },
	's3.update': { job: false, action: 'change S3 service settings' },
	// Installing a TrueNAS update (user's OK 2026-12-10: install, restart stays in TrueNAS; role SYSTEM_UPDATE_WRITE, which also allows update.update,
	// update.download, update.manual and update.file: none listed). Only ever [{train, version, reboot: false}] for the version TrueNAS offers right now
	// (update-writes.ts); never reboot: true, resume or dataset_name. system.reboot and system.shutdown need a full admin and stay out. A long job.
	'update.run': { job: true, action: 'install TrueNAS update' },
	// A certificate for a server's web interface (user's OK 2026-12-15: renew through Let's Encrypt and use it; roles CERTIFICATE_WRITE and SYSTEM_GENERAL_WRITE, which also
	// allow importing certificates and keys, deleting any certificate, and changing the web interface's ports, addresses and allow list: none of that is listed). certificate.create
	// only as a signing request or an ACME certificate (certificate-writes.ts), certificate.delete only for the request the same run just made when the ACME step failed,
	// system.general.update only as {ui_certificate, ui_restart_delay, rollback_timeout} (TrueNAS returns to the old certificate unless system.general.checkin confirms).
	'certificate.create': { job: true, action: 'create certificate' },
	'certificate.delete': { job: true, action: 'delete certificate' },
	// System settings (user's OK 2026-12-16: time zone and keyboard, NTP servers, web interface access, usage data and directory logins, and all services): system.general.update is
	// sent as {ui_certificate | timezone, kbdmap | usage_collection, ds_auth | ui_httpsport, ui_port, ui_httpsredirect, ui_httpsprotocols, ui_address, ui_v6address, ui_allowlist (+ ui_restart_delay and
	// rollback_timeout for the ui_* ones)}, never ui_consolemsg, ui_x_frame_options or a certificate together with anything else (sys-settings-writes.ts). system.ntpserver.* never with `force`.
	// Roles SYSTEM_GENERAL_WRITE and NETWORK_GENERAL_WRITE, which need Full Admin on TrueNAS 27.
	'system.general.update': { job: false, action: 'change the system settings' },
	'system.ntpserver.create': { job: false, action: 'add an NTP server' },
	'system.ntpserver.update': { job: false, action: 'change an NTP server' },
	'system.ntpserver.delete': { job: false, action: 'delete an NTP server' },
	'system.general.checkin': { job: false, action: 'confirm the web interface settings' },
	// Virtual machine power (user's OK 2026-12-16): start (never with overcommit), graceful stop (never forced), restart, power off. Role VM_WRITE, which on TrueNAS 27 needs Full Admin and also
	// allows suspend, resume, create, update, delete, clone and device changes, none of which is listed (vm-writes.ts is the line, a test asserts it).
	'vm.start': { job: false, action: 'start a virtual machine' },
	'vm.stop': { job: true, action: 'stop a virtual machine' },
	'vm.restart': { job: true, action: 'restart a virtual machine' },
	'vm.poweroff': { job: false, action: 'power off a virtual machine' },
	// Suspend, resume and clone (user's request 2026-12-17: "do 2"): `vm.suspend [id]`, `vm.resume [id]` and `vm.clone [id, name]` only (vm-writes.ts and vm-clone.ts are the line).
	'vm.suspend': { job: false, action: 'suspend a virtual machine' },
	'vm.resume': { job: false, action: 'resume a suspended virtual machine' },
	'vm.clone': { job: false, action: 'clone a virtual machine' },
	// Creating a VM (user's OK 2026-12-16): vm.create and three kinds of device. Roles VM_WRITE and VM_DEVICE_WRITE also allow update, delete, clone, PCI/USB/RAW devices: none listed (vm-create.ts is the line).
	'vm.create': { job: false, action: 'create a virtual machine' },
	'vm.device.create': { job: false, action: 'add a device to a virtual machine' },
	// Editing a VM (user's OK 2026-12-16): general settings, a NIC, a CD-ROM or a display, adding and removing a disk, NIC, CD-ROM or display. `vm.delete`, `vm.clone`, PCI/USB/RAW devices and
	// a `devices` list in `vm.update` stay unlisted or never sent (vm-edit.ts is the line).
	'vm.update': { job: false, action: 'change a virtual machine' },
	'vm.device.update': { job: false, action: 'change a device of a virtual machine' },
	'vm.device.delete': { job: false, action: 'remove a device from a virtual machine' },
	// Deleting a VM (user's request 2026-12-17): `vm.delete` only ever as `[id, {zvols: false, force: false}]` (vm-delete.ts is the line; volumes go through the checked volume delete). `vm.clone` stays unlisted.
	'vm.delete': { job: false, action: 'delete a virtual machine' },
	// Replicate to another server (user's OK 2026-12-16): one SSH connection to the other registered server (`keychaincredential.setup_ssh_connection`, semi-automatic, with an administrator's
	// login on the other server that is sent once and never kept), one automatic push `replication.create` bound to periodic snapshot tasks, and a first `replication.run`. Roles
	// KEYCHAIN_CREDENTIAL_WRITE and REPLICATION_TASK_WRITE. **Never** `replication.run_onetime` (update, delete and restore are listed later, each with its own rules), `keychaincredential.create|update|delete`, `replication.config.update`,
	// `allow_from_scratch`, encryption or a netcat transport (replicate.ts is the line, `lib/replicate.ts` the rules). Since 2026-12-19 `replication.create` is also sent as an automatic PULL over
	// SSH into a new local dataset (replicate-pull.ts, `lib/replicate-pull.ts`; the same SSH connection step), and `replication.restore` is listed further down.
	'keychaincredential.setup_ssh_connection': { job: false, action: 'set up an SSH connection to another server' },
	'replication.create': { job: false, action: 'create a replication task' },
	'replication.run': { job: true, action: 'run a replication task' },
	// ... and (user's OK 2026-12-16) switching a task on or off: `replication.update [id, {enabled}]`, never any other field (replication-writes.ts is the line).
	'replication.update': { job: false, action: 'change a replication task' },
	// ... and (user's request 2026-12-17) editing a task and deleting one: replication.update with only the fields replication-edit.ts allows (name, trigger and schedule, retention, readonly, compression,
	// speed limit, retries, hold pending snapshots; never route, direction, transport, SSH connection, snapshot task binding, naming, allow_from_scratch or encryption) and replication.delete [id]
	// (the task only: no snapshot, dataset or SSH connection goes). Same REPLICATION_TASK_WRITE role.
	'replication.delete': { job: false, action: 'delete a replication task' },
	// ... and (user's request 2026-12-19) restoring from a push task: `replication.restore [id, {name, target_dataset}]` and nothing else, always into a NEW dataset on this server
	// (replication-restore.ts is the line; a test asserts the exact call). Same REPLICATION_TASK_WRITE role; `run_onetime` stays unlisted.
	'replication.restore': { job: false, action: 'restore from a replication task' },
	// Cloud sync and rsync tasks (user's request 2026-12-18: "do 1"): run a task now (`cloudsync.sync [id]`, `rsynctask.run [id]`, both jobs) and switch one on or off (`cloudsync.update` and
	// `rsynctask.update` with `{enabled}` and nothing else). Roles CLOUD_SYNC_WRITE and SNAPSHOT_TASK_WRITE, which also allow create, delete, restore, abort and every field of update: none listed
	// (sync-writes.ts is the line, a test asserts it). Never `dry_run`, `cloudsync.restore|abort|create|delete|sync_onetime`, `cloudsync.credentials.*`.
	// Rsync tasks can also be created, edited and deleted (user's request 2026-12-19: "Build rsync tasks"; rsync-writes.ts is the line, a test asserts the exact shapes): `rsynctask.create` over
	// SSH with an existing connection, `rsynctask.update` with only the description, schedule and option flags that differ (or `{enabled}` from sync-writes.ts), `rsynctask.delete [id]`.
	// Never `extra`, `ssh_keyscan`, `quiet`, a module setup, a change of folder, account, other end, connection or direction.
	'cloudsync.sync': { job: true, action: 'run a cloud sync task' },
	'cloudsync.update': { job: false, action: 'switch a cloud sync task on or off' },
	'rsynctask.run': { job: true, action: 'run an rsync task' },
	'rsynctask.update': { job: false, action: 'change an rsync task' },
	'rsynctask.create': { job: false, action: 'create an rsync task' },
	'rsynctask.delete': { job: false, action: 'delete an rsync task' },
	// Boot environments (user's request 2026-12-19: "build the boot environments page"; role BOOT_ENV_WRITE, which on TrueNAS 27 needs Full Admin). Keep flag, use at the next boot,
	// delete and clone, each sent as one object parameter in the shapes boot-writes.ts builds, for an environment read fresh; none is a job. Everything else about the boot pool
	// (`boot.attach`, `boot.detach`, `boot.replace`, `boot.scrub`, `boot.set_scrub_interval`, `boot.update_initramfs`) stays unlisted.
	'boot.environment.keep': { job: false, action: 'keep or stop keeping a boot environment' },
	'boot.environment.activate': { job: false, action: 'choose the boot environment for the next boot' },
	'boot.environment.destroy': { job: false, action: 'delete a boot environment' },
	'boot.environment.clone': { job: false, action: 'clone a boot environment' },
	// Starting a scrub of the boot pool (user's request 2026-12-19: "build the boot pool health section"; same BOOT_ENV_WRITE role): boot.scrub takes no parameters and is a job. TrueNAS has no
	// boot-pool method to stop one, and pool.scrub.scrub is never sent for it.
	'boot.scrub': { job: true, action: 'start a scrub of the boot pool' },
	// Directory services (user's request 2026-12-17: "a control for joining a directory"; role DIRECTORY_SERVICE_WRITE, which on TrueNAS 27 needs Full Admin). Only an Active Directory
	// join (`directoryservices.update` with a Kerberos user typed for that request, hostname and domain, nothing else) and a leave (`directoryservices.leave`, the same kind of login).
	// Never IPA or LDAP, a Kerberos principal, idmap settings, `directoryservices.sync_keytab`, `cache_refresh`, the `kerberos.*` or `idmap.*` methods (directory-writes.ts is the line).
	'directoryservices.update': { job: true, action: 'join or change the directory service' },
	'directoryservices.leave': { job: true, action: 'leave the directory' },
	// Apps settings (user's OK 2026-12-16: choose or unset the apps pool, Docker address pools, registry mirrors and image update checks, the catalog's trains and a sync,
	// pull and delete container images, manage the registries TrueNAS pulls from). docker.update needs DOCKER_WRITE, which on TrueNAS 27 only a Full Admin holds; the rest APPS_WRITE
	// (TrueNAS adds CATALOG_WRITE with it). docker.update is only sent with the fields of DockerUpdateParam; never `docker.backup`, `docker.restore_backup`, `docker.delete_backup`,
	// `app.image.delete` with `force`, or a custom registry script (apps-settings-writes.ts is the line).
	'docker.update': { job: true, action: 'change the Docker settings for apps' },
	'catalog.update': { job: false, action: 'change the catalog trains' },
	'catalog.sync': { job: true, action: 'sync the app catalog' },
	'app.image.pull': { job: true, action: 'pull a container image' },
	'app.image.delete': { job: false, action: 'delete a container image' },
	'app.registry.create': { job: false, action: 'create a container registry login' },
	'app.registry.update': { job: false, action: 'change a container registry login' },
	'app.registry.delete': { job: false, action: 'delete a container registry login' },
	// Network settings (user's OK 2026-12-16: host name, domain, DNS and gateways; interface addresses and DHCP; VLANs, bonds and bridges; static routes; roles NETWORK_GENERAL_WRITE and
	// NETWORK_INTERFACE_WRITE, which on TrueNAS 27 only a Full Admin holds). network.configuration.update only with the fields of NetworkConfigPatch (never the proxy, the hosts file,
	// service announcements or activity filter). An interface change is staged with interface.create/update/delete and applied with interface.commit {rollback: true, checkin_timeout},
	// which TrueNAS undoes by itself unless interface.checkin follows in time; interface.rollback only discards what this same run staged (interface-writes.ts is the line). A wrong
	// gateway, address or route can cut a server off, which is why every interface change goes through the commit-and-confirm flow and the other changes ask for a typed host name.
	'network.configuration.update': { job: false, action: 'change network settings' },
	'staticroute.create': { job: false, action: 'create static route' },
	'staticroute.update': { job: false, action: 'change static route' },
	'staticroute.delete': { job: false, action: 'delete static route' },
	'interface.create': { job: false, action: 'stage a new network interface' },
	'interface.update': { job: false, action: 'stage a network interface change' },
	'interface.delete': { job: false, action: 'stage removing a network interface' },
	'interface.commit': { job: false, action: 'apply network interface changes' },
	'interface.checkin': { job: false, action: 'confirm network interface changes' },
	'interface.rollback': { job: false, action: 'discard staged network interface changes' }
} as const satisfies Record<string, WriteMethod>;

export type WriteMethodName = keyof typeof WRITES;

export const WRITE_METHODS: ReadonlyMap<string, WriteMethod> = new Map(Object.entries(WRITES));

/**
 * What else the write connection may call: log in, stay connected, and read its own jobs.
 * TrueNAS shows a non-admin user only the jobs it started itself, so only this connection can
 * follow the progress and outcome of Remora's actions. Those are reads; it still changes nothing
 * beyond WRITE_METHODS.
 */
const WRITE_CONNECTION_EXTRAS = new Set([
	'auth.login_with_api_key',
	'core.ping',
	'core.get_jobs',
	'core.subscribe',
	'core.unsubscribe',
	// reads that need NETWORK_INTERFACE_WRITE, so only this connection may ask: are changes waiting to be applied (staged by someone else, or by an earlier run), and is TrueNAS waiting for a check-in
	'interface.has_pending_changes',
	'interface.checkin_waiting'
]);

/**
 * The setup of a new server (user's OK 2026-12-07): with an admin's user name and password, typed once on the Servers page and never
 * kept, Remora creates its own read-only user and (if wanted) its write user with the privileges they need, and their API keys. That
 * login is a full administrator's, so it gets a list of its own: it is used by a one-shot session (`bootstrap-session.ts`) that is
 * closed right after, and none of these methods is on the read or write allowlist (a test asserts that). Reads first, then only
 * group, user, privilege and API key *creation*: nothing is ever updated, and the only deletes are of an API key, or a privilege, that the same session just made (so a failed setup leaves no working key and no mis-attached privilege behind).
 */
const BOOTSTRAP_METHODS = new Set([
	'auth.login_ex',
	'auth.login_ex_continue',
	'auth.logout',
	'auth.me',
	'core.ping',
	'system.info',
	'user.query',
	'group.query',
	'privilege.query',
	'api_key.query',
	'group.create',
	'user.create',
	'privilege.create',
	'api_key.create',
	// only ever for a key this same session just made and could not use (see server-setup.ts)
	'api_key.delete',
	// only ever for a privilege this same session just made that TrueNAS attached to the wrong group (see makePrivilege in server-setup.ts)
	'privilege.delete'
]);

export function isBootstrapMethod(method: string): boolean {
	return BOOTSTRAP_METHODS.has(method);
}

/**
 * What a one-shot administrator session may call for the power controls (restart and shut down). A third list on purpose: the setup
 * session must never be able to restart a server, and neither the read nor the write connection holds the roles these need
 * (`system.reboot` and `system.shutdown` need FULL_ADMIN, which Remora never keeps a key for). The login is typed for each action.
 */
const POWER_METHODS = new Set(['auth.login_ex', 'auth.login_ex_continue', 'auth.logout', 'auth.me', 'core.ping', 'system.info', 'system.reboot', 'system.shutdown']);

export function isPowerMethod(method: string): boolean {
	return POWER_METHODS.has(method);
}

export class MethodNotAllowed extends Error {
	override name = 'MethodNotAllowed';
	readonly method: string;
	constructor(method: string, list: 'read' | 'write' | 'setup' | 'power') {
		super(`Method "${method}" is not on the ${list} allowlist`);
		this.method = method;
	}
}

export function isReadMethod(method: string): boolean {
	return READ_METHODS.has(method);
}

export function isWriteMethod(method: string): boolean {
	return WRITE_METHODS.has(method) || WRITE_CONNECTION_EXTRAS.has(method);
}
