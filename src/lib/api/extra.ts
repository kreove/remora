/**
 * Types for the few methods no committed schema holds. TrueNAS 27 lists in `core.get_methods` only what the key may call, so the read
 * key's schema has no write methods, and the S3 ones are new in 27, so there is no earlier schema to take them from either (see
 * `--fill-from` in scripts/api-generate.ts). These are written by hand from the box's API docs for v27.0.0, and are deliberately
 * narrower than what TrueNAS accepts: they are exactly the shapes Remora sends.
 */
export interface S3GrantParam {
	principal_type: 'USER' | 'GROUP' | 'EVERYONE';
	xid?: number;
	access: 'READONLY' | 'WRITEONLY' | 'READWRITE' | 'DENY';
}

export interface S3ListenerParam {
	address: string;
	port: number;
	tls: boolean;
}

/** What Remora sends to ask TrueNAS for a signing request (RSA key, the names it is for) and then for an ACME certificate made from it. */
export interface CertificateCsrParam {
	create_type: 'CERTIFICATE_CREATE_CSR';
	name: string;
	common: string;
	san: string[];
	key_type: 'RSA';
	key_length: 2048;
	digest_algorithm: 'SHA256';
}

export interface CertificateAcmeParam {
	create_type: 'CERTIFICATE_CREATE_ACME';
	name: string;
	csr_id: number;
	tos: true;
	acme_directory_uri: string;
	/** Each name of the request to the id of the DNS authenticator that proves it. */
	dns_mapping: Record<string, number>;
}

/** The few network settings Remora changes (never the proxy, the hosts file, the service announcements or the activity filter). Empty string clears a gateway or name server. */
export interface NetworkConfigPatch {
	hostname?: string;
	domain?: string;
	ipv4gateway?: string;
	ipv6gateway?: string;
	nameserver1?: string;
	nameserver2?: string;
	nameserver3?: string;
	domains?: string[];
}

export interface InterfaceAliasParam {
	type: 'INET' | 'INET6';
	address: string;
	netmask: number;
}

/** What Remora sends to change or make an interface: only the fields the form owns, only the ones that differ on an update. Never failover fields, `fec_mode` or the name of an existing interface. */
export interface InterfaceParam {
	name?: string;
	type?: 'BRIDGE' | 'LINK_AGGREGATION' | 'VLAN';
	description?: string;
	ipv4_dhcp?: boolean;
	ipv6_auto?: boolean;
	aliases?: InterfaceAliasParam[];
	mtu?: number | null;
	bridge_members?: string[];
	enable_learning?: boolean;
	stp?: boolean;
	lag_protocol?: 'LACP' | 'FAILOVER' | 'LOADBALANCE' | 'ROUNDROBIN' | 'NONE';
	xmit_hash_policy?: 'LAYER2' | 'LAYER2+3' | 'LAYER3+4' | null;
	lacpdu_rate?: 'SLOW' | 'FAST' | null;
	lag_ports?: string[];
	vlan_parent_interface?: string;
	vlan_tag?: number;
	vlan_pcp?: number | null;
}

/** What Remora sends to change the Docker service's settings: only fields that differ, never `pool` outside the pool action. */
export interface DockerUpdateParam {
	enable_image_updates?: boolean;
	address_pools?: { base: string; size: number }[];
	cidr_v6?: string;
	registry_mirrors?: { url: string; insecure: boolean }[];
	pool?: string | null;
	migrate_applications?: boolean;
}

export interface RegistryParam {
	name?: string;
	description?: string | null;
	username?: string;
	password?: string;
	uri?: string;
}

/** What Remora sends to change the system settings: only fields that differ; the ui_* ones come with the restart delay and the roll-back timer. */
export interface GeneralUpdateParam {
	ui_certificate?: number;
	timezone?: string;
	kbdmap?: string;
	usage_collection?: boolean;
	ds_auth?: boolean;
	ui_httpsport?: number;
	ui_port?: number;
	ui_httpsredirect?: boolean;
	ui_httpsprotocols?: string[];
	ui_address?: string[];
	ui_v6address?: string[];
	ui_allowlist?: string[];
	ui_restart_delay?: number;
	rollback_timeout?: number;
}

export interface NtpParam {
	address?: string;
	burst?: boolean;
	iburst?: boolean;
	prefer?: boolean;
	minpoll?: number;
	maxpoll?: number;
	nts?: boolean;
}

export interface ExtraMethods {
	// Not in the read-only key's schema (it lists no write methods); shapes from the box's own API docs (v27.0.0).
	'pool.dataset.rename': { params: [string, { new_name: string; force: true }]; result: null };
	'pool.dataset.promote': { params: [string]; result: null };
	// Jobs (the result is a job id). Lock is never forced; unlock takes one dataset's passphrase and nothing else.
	'pool.dataset.lock': { params: [string, { force_umount: false }]; result: number };
	'pool.dataset.unlock': { params: [string, { datasets: [{ name: string; passphrase: string }] }]; result: number };
	// One entry only, type USER or GROUP (never DATASET, the object quotas or PROJECT); a quota_value of 0 removes the quota.
	'pool.dataset.set_quota': { params: [string, [{ quota_type: 'USER' | 'GROUP'; id: string; quota_value: number }]]; result: null };
	// Apps settings (user's OK 2026-12-16): the Docker service, the catalog's trains, images and registries.
	// Replicate to another server (user's OK 2026-12-16): the SSH connection, an automatic push task, and a first run (a job).
	'keychaincredential.setup_ssh_connection': { params: [SshSetupParam]; result: { id: number; name: string } };
	'replication.create': { params: [ReplicationCreateParam | ReplicationPullParam]; result: { id: number } };
	'replication.run': { params: [number]; result: number };
	// Switch a task on or off: `enabled` is the only field ever sent.
	'replication.update': { params: [number, ReplicationUpdateParam]; result: unknown };
	// Deleting a task (user's request 2026-12-17): the id and nothing else; no snapshot, dataset or SSH connection is removed.
	'replication.delete': { params: [number]; result: boolean };
	// Restoring from a push task (user's request 2026-12-19): the task's id, a name for the new pull task and a NEW local dataset; answers the task it made.
	'replication.restore': { params: [number, { name: string; target_dataset: string }]; result: { id: number; enabled?: boolean } };
	// Virtual machine power (user's OK 2026-12-16): never overcommit, never force. stop and restart are jobs.
	'vm.start': { params: [number, { overcommit: false }]; result: null };
	'vm.stop': { params: [number, { force: false; force_after_timeout: false }]; result: number };
	'vm.restart': { params: [number]; result: number };
	'vm.poweroff': { params: [number]; result: null };
	// Suspend, resume and clone (user's request 2026-12-17): the id, and for a clone the new name; never an automatic name.
	'vm.suspend': { params: [number]; result: null };
	'vm.resume': { params: [number]; result: null };
	'vm.clone': { params: [number, string]; result: boolean };
	// Cloud sync and rsync (user's request 2026-12-18): run a task now (jobs) and switch one on or off; `enabled` is the only field ever sent.
	'cloudsync.sync': { params: [number]; result: number };
	'cloudsync.update': { params: [number, { enabled: boolean }]; result: unknown };
	'rsynctask.run': { params: [number]; result: number };
	// Rsync tasks (user's request 2026-12-19): create over SSH, change the description, schedule and option flags, delete. See server/rsync-writes.ts for what is ever sent.
	'rsynctask.update': { params: [number, RsyncUpdateParam]; result: unknown };
	'rsynctask.create': { params: [RsyncCreateParam]; result: { id: number } };
	'rsynctask.delete': { params: [number]; result: boolean };
	// Upgrading a pool's ZFS feature flags (user's request 2026-12-17): the pool's id and nothing else; one way, see pool-upgrade.ts.
	'pool.upgrade': { params: [number]; result: true };
	// Deleting a VM (user's request 2026-12-17): never `zvols: true` or `force: true`.
	'vm.delete': { params: [number, { zvols: false; force: false }]; result: boolean };
	// Creating a VM (user's OK 2026-12-16): only these fields, then a disk (new volume), a NIC and a CD-ROM one call each. Never pinning, firmware files, command-line arguments, passthrough or a display password.
	'vm.create': {
		params: [
			{
				name: string;
				description: string;
				vcpus: number;
				cores: number;
				threads: number;
				memory: number;
				bootloader: 'UEFI' | 'UEFI_CSM';
				enable_secure_boot: boolean;
				trusted_platform_module: boolean;
				cpu_mode: 'HOST-MODEL' | 'CUSTOM';
				time: 'LOCAL' | 'UTC';
				autostart: boolean;
				shutdown_timeout: number;
				ensure_display_device: boolean;
			}
		];
		result: { id: number; name: string };
	};
	'vm.update': {
		params: [
			number,
			Partial<{
				name: string;
				description: string;
				vcpus: number;
				cores: number;
				threads: number;
				memory: number;
				bootloader: 'UEFI' | 'UEFI_CSM';
				enable_secure_boot: boolean;
				trusted_platform_module: boolean;
				cpu_mode: 'CUSTOM' | 'HOST-MODEL' | 'HOST-PASSTHROUGH';
				time: 'LOCAL' | 'UTC';
				autostart: boolean;
				shutdown_timeout: number;
				cpuset: string | null;
				pin_vcpus: boolean;
			}>
		];
		result: { id: number };
	};
	'vm.device.update': { params: [number, { attributes: Record<string, unknown> } | { order: number }]; result: { id: number } };
	'vm.device.delete': { params: [number, { force: false; raw_file: false; zvol: false }]; result: boolean };
	'vm.device.create': {
		params: [
			{
				vm: number;
				attributes:
					| { dtype: 'DISK'; type: 'VIRTIO' | 'AHCI'; create_zvol: true; zvol_name: string; zvol_volsize: number }
					| { dtype: 'NIC'; type: 'VIRTIO' | 'E1000'; nic_attach: string }
					| { dtype: 'CDROM'; path: string }
					// Passthrough (user's OK 2026-12-19): only an identifier TrueNAS listed; see vm-passthrough.ts.
					| { dtype: 'PCI'; pptdev: string }
					| { dtype: 'USB'; usb: { vendor_id: string | null; product_id: string | null }; controller_type: string; device: null }
					| { dtype: 'DISPLAY'; type: 'VNC' | 'SPICE'; resolution: string; bind: string; port: number | null; web: boolean; wait: false; password?: string };
			}
		];
		result: { id: number };
	};
	'docker.update': { params: [DockerUpdateParam]; result: number };
	// Joining an Active Directory domain: the Kerberos user typed for the request, hostname and domain only. Leaving takes the same kind of login.
	'directoryservices.update': {
		params: [{ service_type: 'ACTIVEDIRECTORY'; credential: { credential_type: 'KERBEROS_USER'; username: string; password: string }; enable: true; configuration: { service_type: 'ACTIVEDIRECTORY'; hostname: string; domain: string; computer_account_ou?: string } }];
		result: number;
	};
	// Boot environments: one object parameter each (the 27 docs show no positional ones); none is a job.
	'ssh.update': { params: [{ tcpport?: number; bindiface?: string[]; passwordauth?: boolean; tcpfwd?: boolean; compression?: boolean }]; result: unknown };
	'ups.update': {
		params: [{ mode?: 'MASTER' | 'SLAVE'; identifier?: string; description?: string; driver?: string; port?: string; remotehost?: string; remoteport?: number; shutdown?: 'LOWBATT' | 'BATT'; shutdowntimer?: number; powerdown?: boolean; nocommwarntime?: number | null; hostsync?: number; rmonitor?: boolean; monuser?: string; monpwd?: string }];
		result: unknown;
	};
	'snmp.update': {
		params: [{ location?: string; contact?: string; traps?: boolean; v3?: boolean; v3_username?: string; v3_authtype?: '' | 'MD5' | 'SHA'; v3_privproto?: 'AES' | 'DES' | null; loglevel?: number; zilstat?: boolean; community?: string; v3_password?: string; v3_privpassphrase?: string }];
		result: unknown;
	};
	// The share-level permissions of one SMB share, the whole list at once. Each entry names its principal in exactly one way.
	'sharing.smb.setacl': {
		params: [{ share_name: string; share_acl: Array<{ ae_perm: 'FULL' | 'CHANGE' | 'READ'; ae_type: 'ALLOWED' | 'DENIED'; ae_who_sid?: string; ae_who_id?: { id_type: 'USER' | 'GROUP'; id: number }; ae_who_str?: string }> }];
		result: unknown;
	};
	'smb.update': { params: [{ netbiosname?: string; workgroup?: string; description?: string; minimum_protocol?: 'SMB1' | 'SMB2' | 'SMB3'; encryption?: 'DEFAULT' | 'NEGOTIATE' | 'DESIRED' | 'REQUIRED'; aapl_extensions?: boolean; localmaster?: boolean; multichannel?: boolean; bindip?: string[] }]; result: unknown };
	'nfs.update': { params: [{ protocols?: Array<'NFSV3' | 'NFSV4'>; bindip?: string[]; mountd_port?: number | null; rpcstatd_port?: number | null; rpclockd_port?: number | null; userd_manage_gids?: boolean }]; result: unknown };
	'boot.scrub': { params: []; result: number };
	'boot.environment.keep': { params: [{ id: string; value: boolean }]; result: unknown };
	'boot.environment.activate': { params: [{ id: string }]; result: unknown };
	'boot.environment.destroy': { params: [{ id: string }]; result: null };
	'boot.environment.clone': { params: [{ id: string; target: string }]; result: unknown };
	'directoryservices.leave': { params: [{ credential: { credential_type: 'KERBEROS_USER'; username: string; password: string } }]; result: number };
	'catalog.update': { params: [{ preferred_trains: string[] }]; result: unknown };
	'catalog.sync': { params: []; result: number };
	'app.image.pull': { params: [{ image: string; auth_config?: { username: string; password: string }; registry_uri?: string }]; result: number };
	'app.image.delete': { params: [string, { force: false }]; result: boolean };
	'app.registry.create': { params: [RegistryParam & { name: string; username: string; password: string }]; result: unknown };
	'app.registry.update': { params: [number, RegistryParam]; result: unknown };
	'app.registry.delete': { params: [number]; result: null };
	// Network (user's OK 2026-12-16). Interface changes are staged by create/update/delete and only take effect with commit, which TrueNAS undoes by itself unless checkin follows in time.
	'network.configuration.update': { params: [NetworkConfigPatch]; result: unknown };
	'staticroute.create': { params: [{ destination: string; gateway: string; description: string }]; result: { id: number } };
	'staticroute.update': { params: [number, { destination?: string; gateway?: string; description?: string }]; result: unknown };
	'staticroute.delete': { params: [number]; result: boolean };
	'interface.create': { params: [InterfaceParam]; result: unknown };
	'interface.update': { params: [string, InterfaceParam]; result: unknown };
	'interface.delete': { params: [string]; result: string };
	'interface.commit': { params: [{ rollback: true; checkin_timeout: number }]; result: null };
	'interface.checkin': { params: []; result: null };
	'interface.rollback': { params: []; result: null };
	'interface.has_pending_changes': { params: []; result: boolean };
	'interface.checkin_waiting': { params: []; result: number | null };
	'alert.dismiss': { params: [string]; result: null };
	'alert.restore': { params: [string]; result: null };
	'pool.snapshot.hold': { params: [string, { recursive: false }]; result: null };
	'pool.snapshot.release': { params: [string, { recursive: false }]; result: null };
	// TrueNAS 27 refuses pool.snapshot.rename ("Use zfs.resource.snapshot.rename to rename snapshots"); that one takes paths and needs no force.
	'zfs.resource.snapshot.rename': { params: [{ current_name: string; new_name: string }]; result: null };
	'certificate.create': { params: [CertificateCsrParam | CertificateAcmeParam]; result: number };
	'certificate.delete': { params: [number, false]; result: number };
	'system.general.update': { params: [GeneralUpdateParam]; result: unknown };
	'system.ntpserver.create': { params: [NtpParam & { address: string }]; result: unknown };
	'system.ntpserver.update': { params: [number, NtpParam]; result: unknown };
	'system.ntpserver.delete': { params: [number]; result: boolean };
	'system.general.checkin': { params: []; result: unknown };
	'sharing.s3.create': { params: [{ name: string; layout: 'BUCKET' | 'DATASET'; owner: string; grants: S3GrantParam[]; enabled: boolean; dataset?: string }]; result: { id: number } };
	'sharing.s3.update': { params: [number, { owner?: string; grants?: S3GrantParam[]; enabled?: boolean }]; result: unknown };
	'sharing.s3.delete': { params: [number]; result: boolean };
	's3.accesskey.create': { params: [{ name: string; username: string; enabled: boolean; expires_at?: { $date: number } }]; result: { id: number; access_key: string; secret: string } };
	's3.accesskey.update': { params: [number, { name?: string; enabled?: boolean; expires_at?: { $date: number } | null; rotate?: true }]; result: { id: number; access_key: string; secret?: string } };
	's3.accesskey.delete': { params: [number]; result: boolean };
	's3.update': { params: [{ listeners?: S3ListenerParam[]; certificate?: number | null; region?: string }]; result: unknown };
}

/** The SSH connection Remora asks TrueNAS to set up from this server to another one, with an administrator's login on the other (semi-automatic setup). Nothing else is sent. */
export interface SshSetupParam {
	private_key: { generate_key: true; name: string };
	connection_name: string;
	setup_type: 'SEMI-AUTOMATIC';
	semi_automatic_setup: { url: string; verify_ssl: boolean; admin_username: string; password: string; otp_token?: string };
}

/** What Remora ever changes on a replication task (replication-edit.ts): never the route, direction, transport, SSH connection, naming, from-scratch or encryption. */
export interface ReplicationUpdateParam {
	enabled?: boolean;
	name?: string;
	auto?: boolean;
	schedule?: { minute: string; hour: string; dom: string; month: string; dow: string; begin: string; end: string } | null;
	retention_policy?: 'SOURCE' | 'NONE' | 'CUSTOM';
	lifetime_value?: number | null;
	lifetime_unit?: 'HOUR' | 'DAY' | 'WEEK' | 'MONTH' | 'YEAR' | null;
	readonly?: 'SET' | 'REQUIRE' | 'IGNORE';
	compression?: 'LZ4' | 'PIGZ' | 'PLZIP' | null;
	speed_limit?: number | null;
	retries?: number;
	hold_pending_snapshots?: boolean;
}

/** An rsync task over SSH with an existing SSH connection (user's request 2026-12-19). No `extra`, `ssh_keyscan` or `quiet`, and never a module. */
export interface RsyncCreateParam {
	path: string;
	user: string;
	mode: 'SSH';
	remotehost: string;
	remoteport: number;
	ssh_credentials: number;
	remotepath: string;
	direction: 'PUSH' | 'PULL';
	desc: string;
	schedule: { minute: string; hour: string; dom: string; month: string; dow: string };
	recursive: boolean;
	times: boolean;
	compress: boolean;
	archive: boolean;
	delete: boolean;
	preserveperm: boolean;
	preserveattr: boolean;
	delayupdates: boolean;
	enabled: boolean;
	validate_rpath: boolean;
}

/** What an update ever carries: the description, the schedule, the option flags, or `enabled` alone (switching on and off, sync-writes.ts). */
export interface RsyncUpdateParam {
	desc?: string;
	schedule?: { minute: string; hour: string; dom: string; month: string; dow: string };
	enabled?: boolean;
	recursive?: boolean;
	times?: boolean;
	compress?: boolean;
	archive?: boolean;
	delete?: boolean;
	preserveperm?: boolean;
	preserveattr?: boolean;
	delayupdates?: boolean;
}

/** An automatic pull over SSH on its own schedule (no snapshot task is bound to a pull) into a new dataset here: the other shape Remora creates (user's request 2026-12-19). */
export interface ReplicationPullParam {
	name: string;
	direction: 'PULL';
	transport: 'SSH';
	ssh_credentials: number;
	source_datasets: [string];
	target_dataset: string;
	recursive: boolean;
	naming_schema: [string];
	auto: true;
	schedule: { minute: string; hour: string; dom: string; month: string; dow: string; begin: string; end: string };
	retention_policy: 'SOURCE';
	readonly: 'SET';
	allow_from_scratch: false;
	/** Off, or on with a passphrase: TrueNAS then encrypts the new dataset and keeps the passphrase for the automatic runs. */
	encryption: false | true;
	encryption_inherit?: false;
	encryption_key_format?: 'PASSPHRASE';
	encryption_key?: string;
	encryption_key_location?: '$TrueNAS';
	enabled: true;
}

/** An automatic push replication bound to periodic snapshot tasks: one of the two shapes Remora creates. */
export interface ReplicationCreateParam {
	name: string;
	direction: 'PUSH';
	transport: 'SSH';
	ssh_credentials: number;
	source_datasets: [string];
	target_dataset: string;
	recursive: boolean;
	periodic_snapshot_tasks: number[];
	auto: true;
	schedule: null;
	retention_policy: 'SOURCE';
	readonly: 'SET';
	allow_from_scratch: false;
	encryption: false | true;
	encryption_inherit?: false;
	encryption_key_format?: 'PASSPHRASE';
	encryption_key?: string;
	encryption_key_location?: '$TrueNAS';
	enabled: true;
}
