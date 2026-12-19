/**
 * Setting Remora up on a new TrueNAS server from an administrator's login: what is created and under which rules. Pure, so the rules
 * can be tested; `server/server-setup.ts` does the talking to TrueNAS.
 *
 * Remora gets the same shape of access it has on the first server: a read-only user (`remora-reader`, privilege `Remora reads` =
 * Read-Only Administrator) and, if changes are wanted there, a write user (`remora-writer`, privilege `Remora writes`) that holds only
 * the roles of the features that were picked. Each user belongs to its own group, the privilege is given to that group, and each
 * user gets an API key, which is what Remora keeps.
 *
 * **Nothing that already exists is ever changed.** What is missing is created, what is there is reused (and only an API key is added),
 * and what is there but is not what Remora would have made (a user that is not a local account, a privilege that holds roles Remora
 * never uses) blocks the setup, with the reason, instead of being edited.
 */

export const SETUP_NAMES = {
	reader: { user: 'remora-reader', group: 'remora-readers', privilege: 'Remora reads', fullName: 'Remora (read-only)' },
	writer: { user: 'remora-writer', group: 'remora-writers', privilege: 'Remora writes', fullName: 'Remora (changes)' }
} as const;

export type SetupWho = keyof typeof SETUP_NAMES;

export const READ_ROLES: readonly string[] = ['READONLY_ADMIN'];

/** A group of TrueNAS roles that belongs to one thing Remora can do. */
export interface WriteSet {
	id: string;
	label: string;
	/** The individual roles this needs (TrueNAS 25.10 and older accept a privilege made of them). */
	roles: readonly string[];
	/**
	 * What to grant on TrueNAS 27 and later, which accepts only the four predefined group roles in a privilege (`privilege.create` rejects an
	 * individual role): the predefined role whose expansion holds all `roles` (`lacks`: what that role leaves out of this feature), or null when
	 * only FULL_ADMIN covers it, which Remora never asks for. Read from `privilege.roles` on a TrueNAS 27.0.0 (2026-12-12).
	 */
	predefined: { role: string; lacks?: string } | null;
	/** On by default. The broad ones (that can do much more than Remora ever asks) are off. */
	default: boolean;
	/** Said next to the tick box when the role can do far more than the feature needs. */
	caution?: string;
}

export const WRITE_SETS: readonly WriteSet[] = [
	{ id: 'shares', label: 'SMB and NFS shares, and starting and stopping those services', roles: ['SHARING_SMB_WRITE', 'SHARING_NFS_WRITE'], predefined: { role: 'SHARING_ADMIN' }, default: true },
	{ id: 'apps', label: 'Apps: start, stop, upgrade, install, delete', roles: ['APPS_WRITE'], predefined: null, default: true },
	{ id: 'snapshots', label: 'Snapshots and periodic snapshot tasks', roles: ['SNAPSHOT_WRITE', 'SNAPSHOT_DELETE', 'SNAPSHOT_TASK_WRITE'], predefined: { role: 'REPLICATION_ADMIN', lacks: 'deleting snapshots (SNAPSHOT_DELETE is in neither Sharing Admin nor Replication Admin)' }, default: true },
	{ id: 'datasets', label: 'Datasets: create, edit, delete empty ones', roles: ['DATASET_WRITE', 'DATASET_DELETE'], predefined: { role: 'SHARING_ADMIN', lacks: 'deleting datasets (DATASET_DELETE is in neither Sharing Admin nor Replication Admin)' }, default: true },
	{ id: 'files', label: 'File permissions and access control lists', roles: ['FILESYSTEM_ATTRS_WRITE'], predefined: { role: 'SHARING_ADMIN' }, default: true },
	{ id: 'scrub-schedule', label: 'Scrub schedules', roles: ['POOL_SCRUB_WRITE'], predefined: null, default: true },
	{ id: 'scrub-control', label: 'Starting and stopping a scrub, and creating and changing pools', roles: ['POOL_WRITE'], predefined: null, default: false, caution: 'Remora uses this role to start and stop scrubs, to create pools and to change them (add, replace, attach and remove disks; creating and adding erase the disks they use). TrueNAS has no narrower role for any of it: it also allows exporting and destroying pools. Remora never asks for that, but the key could.' },
	{ id: 'iscsi', label: 'iSCSI targets, extents, portals and CHAP credentials', roles: ['SHARING_ISCSI_WRITE'], predefined: { role: 'SHARING_ADMIN' }, default: false, caution: 'Remora creates, edits and deletes targets, extents, LUN links, portals, initiator groups and CHAP credentials, never the global settings (base name, port, iSNS), and a change that would cut a connected client off needs your tick. The role also allows those global settings, but the key could.' },
	{ id: 'nvmeof', label: 'NVMe over fabrics subsystems, namespaces, ports and hosts', roles: ['SHARING_NVME_TARGET_WRITE'], predefined: { role: 'SHARING_ADMIN' }, default: false, caution: 'Remora creates, edits and deletes subsystems, namespaces, TCP ports, host NQNs and the links between them, never the global settings (base NQN, RDMA, ANA) and never a DH-HMAC-CHAP key, and a change that would cut a connected host off needs your tick. The role also allows those global settings, but the key could.' },
	{ id: 's3', label: 'S3 buckets, access keys and the S3 service settings', roles: ['SHARING_S3_WRITE'], predefined: { role: 'SHARING_ADMIN' }, default: false, caution: 'Remora creates, changes and removes buckets (their data is kept), makes access keys for ordinary accounts and changes where the service listens. The role also allows recovering buckets and destroying old object versions, which Remora never asks for, but the key could.' },
	{ id: 'certificates', label: "Certificates: get one from Let's Encrypt and use it for the web interface", roles: ['CERTIFICATE_WRITE', 'SYSTEM_GENERAL_WRITE'], predefined: null, default: false, caution: "Remora makes a signing request and a Let's Encrypt certificate with a DNS authenticator you made in TrueNAS, and switches the web interface to a certificate (it restarts, and TrueNAS goes back by itself unless Remora confirms). The roles also allow importing certificates with their keys, deleting any certificate and changing the interface's ports and addresses, which Remora never asks for, but the key could." },
	{ id: 'docker', label: 'Apps settings: the apps pool, Docker address pools and registry mirrors', roles: ['DOCKER_WRITE'], predefined: null, default: false, caution: 'Remora chooses or unsets the apps pool, changes the address pools, IPv6 network, registry mirrors and image update check, and never backs up or restores apps. The role also allows those backups and restores, which Remora never asks for, but the key could. On TrueNAS 27 it needs Full Admin, which this write user then holds as well. Images, registries and the catalog use the Apps feature above.' },
	{ id: 'system', label: 'System settings: time zone, NTP servers, web interface access and all services', roles: ['SYSTEM_GENERAL_WRITE', 'NETWORK_GENERAL_WRITE', 'SERVICE_WRITE', 'SSH_WRITE'], predefined: null, default: false, caution: 'Remora changes the time zone and keyboard, NTP servers, usage data and directory logins, the web interface ports, listen addresses, allow list and TLS versions (with TrueNAS\'s roll-back timer), the SSH port, interfaces and password sign-in, and starts, stops and restarts any service, SSH included. The roles also allow a good deal more (other general settings, the update train), which Remora never asks for, but the key could. On TrueNAS 27 they need Full Admin, which this write user then holds as well.' },
	{ id: 'network', label: 'Network settings: names, gateways, interfaces, VLANs, bonds, bridges and static routes', roles: ['NETWORK_GENERAL_WRITE', 'NETWORK_INTERFACE_WRITE'], predefined: null, default: false, caution: 'Remora changes the host name, domain, name servers and gateways, interface addresses and DHCP, VLANs, bonds and bridges, and static routes, never the proxy, the hosts file or failover. Interface changes are applied with a roll-back timer that TrueNAS runs, but the gateway and name server changes apply at once. On TrueNAS 27 these roles need Full Admin, which this write user then holds as well.' },
	{ id: 'sync-tasks', label: 'Running and switching cloud sync and rsync tasks', roles: ['CLOUD_SYNC_WRITE', 'SNAPSHOT_TASK_WRITE'], predefined: null, default: false, caution: 'Remora runs a cloud sync or rsync task you pick and switches one on or off. The roles also allow creating, changing and deleting any cloud sync or rsync task, which Remora never asks for, but the key could. On TrueNAS 27 they need Full Admin, which this write user then holds as well.' },
	{ id: 'replication', label: 'Replicating to another server: SSH connection and replication tasks', roles: ['KEYCHAIN_CREDENTIAL_WRITE', 'REPLICATION_TASK_WRITE'], predefined: null, default: false, caution: 'Remora sets up one SSH connection to another registered server (with an administrator login you type each time, never kept), creates a push replication task and runs it. The roles also allow changing or deleting any replication task and any stored credential, which Remora never asks for, but the key could. On TrueNAS 27 they need Full Admin (the Replication Admin role may not include the credential role), which this write user then holds as well.' },
	{ id: 'vms', label: 'Virtual machines: create, start, stop, restart and power off', roles: ['VM_WRITE', 'VM_DEVICE_WRITE'], predefined: null, default: false, caution: 'Remora only creates (a disk, a network card and an installation image), starts, gracefully stops, restarts and powers off virtual machines, never edits, deletes or clones one and never overcommits memory. The role also allows all of those, which Remora never asks for, but the key could. On TrueNAS 27 it needs Full Admin, which this write user then holds as well.' },
	{ id: 'boot', label: 'Boot environments: keep, choose for the next boot, delete and clone', roles: ['BOOT_ENV_WRITE'], predefined: null, default: false, caution: 'Remora keeps or stops keeping, chooses for the next boot, deletes (never the running or next one) and clones boot environments, and only reads the rest. The role may allow more about the boot pool, which Remora never asks for, but the key could. On TrueNAS 27 it needs Full Admin, which this write user then holds as well.' },
	{ id: 'directory', label: 'Joining and leaving an Active Directory domain', roles: ['DIRECTORY_SERVICE_WRITE'], predefined: null, default: false, caution: 'Remora only joins and leaves an Active Directory domain, with a domain administrator\'s login typed each time and never kept, and only reads the rest. The role also allows changing the directory settings, keytabs and ID mapping, which Remora never asks for, but the key could. On TrueNAS 27 it needs Full Admin, which this write user then holds as well.' },
	{ id: 'alerts', label: 'Dismissing and restoring alerts', roles: ['ALERT_LIST_WRITE'], predefined: null, default: false, caution: 'Remora only hides an alert and shows it again. The role allows nothing more about alerts, but on TrueNAS 27 it needs Full Admin, which this write user then holds as well.' },
	{ id: 'updates', label: 'Installing TrueNAS updates', roles: ['SYSTEM_UPDATE_WRITE'], predefined: null, default: false, caution: 'Remora only installs the update TrueNAS offers, never restarts, and never changes the train or profile. The role also allows those and installing from a file, but the key could.' },
	{ id: 'accounts', label: 'Sharing users and groups', roles: ['ACCOUNT_WRITE'], predefined: null, default: false, caution: 'This role also allows changing any user\'s password, sudo rights and API keys. Remora only creates plain sharing accounts, but the key could do more.' }
];

/** The roles a set of picked features needs, without repeats. Unknown ids are ignored. */
export function rolesFor(setIds: readonly string[]): string[] {
	const roles = new Set<string>();
	for (const s of WRITE_SETS) if (setIds.includes(s.id)) for (const r of s.roles) roles.add(r);
	return [...roles];
}

/** The four roles TrueNAS 27 lets a privilege hold. */
export const PREDEFINED_ROLES: readonly string[] = ['FULL_ADMIN', 'READONLY_ADMIN', 'SHARING_ADMIN', 'REPLICATION_ADMIN'];

/**
 * Whether a TrueNAS release takes only the predefined group roles in a privilege: 27.0 and later ("Using custom privilege sets is
 * deprecated and will be removed in TrueNAS 28. `privilege.create` and `privilege.update` reject an individual role", from the API docs of
 * 27.0.0). `version` is what `system.info` says ("27.0.0", "TrueNAS-27.0.0-RC.1"); an unreadable one counts as an older release.
 */
export function predefinedOnly(version: string | null | undefined): boolean {
	const m = /(\d+)\.\d+/.exec(version ?? '');
	return !!m && Number(m[1]) >= 27;
}

export interface WriterRoles {
	/** What the write user's privilege is made of. */
	roles: string[];
	/** Ticked features this release cannot give without FULL_ADMIN: left out. */
	unavailable: WriteSet[];
	/** Ticked features that will only partly work, and what is missing. */
	partial: Array<{ set: WriteSet; lacks: string }>;
}

/** The roles for the picked features on a release: individual roles before 27, predefined group roles from 27 on (FULL_ADMIN only when asked for with `fullAdmin`). */
export function writerRoles(setIds: readonly string[], predefined: boolean, fullAdmin = false): WriterRoles {
	if (!predefined) return { roles: rolesFor(setIds), unavailable: [], partial: [] };
	// the person chose to give the write user Full Admin (the only way to get every feature on 27): one role covers all that was ticked
	if (fullAdmin) return { roles: WRITE_SETS.some((s) => setIds.includes(s.id)) ? ['FULL_ADMIN'] : [], unavailable: [], partial: [] };
	const roles = new Set<string>();
	const unavailable: WriteSet[] = [];
	const partial: WriterRoles['partial'] = [];
	for (const s of WRITE_SETS) {
		if (!setIds.includes(s.id)) continue;
		if (!s.predefined) unavailable.push(s);
		else {
			roles.add(s.predefined.role);
			if (s.predefined.lacks) partial.push({ set: s, lacks: s.predefined.lacks });
		}
	}
	return { roles: [...roles], unavailable, partial };
}

/** Every role Remora might ever give its write user: anything a reused privilege holds beyond these blocks the setup. */
const KNOWN_WRITE_ROLES = new Set([...WRITE_SETS.flatMap((s) => s.roles), 'SHARING_ADMIN', 'REPLICATION_ADMIN']);
/** TrueNAS adds roles that the picked ones imply (APPS_WRITE brings CATALOG_WRITE, and so on): these are fine in a reused privilege. */
const IMPLIED_OK = /^(?:[A-Z_]+_READ|READONLY_ADMIN|CATALOG_WRITE|POOL_SCRUB_WRITE|SHARING_[A-Z]+_WRITE|DOCKER_WRITE)$/;

/** What the setup found on the server, from read-only queries. */
export interface ServerState {
	/** TrueNAS 27 and later: a privilege may hold only the predefined group roles (see `predefinedOnly`). Unset: older. */
	predefinedOnly?: boolean;
	/** The administrator's own roles (from `auth.me`). */
	adminRoles: readonly string[];
	groups: ReadonlyArray<{ id: number; name: string; builtin: boolean; gid?: number | null }>;
	users: ReadonlyArray<{ id: number; username: string; local: boolean; builtin: boolean; /** Ids of the groups it belongs to, its own group included. */ memberOf: readonly number[] }>;
	privileges: ReadonlyArray<{ id: number; name: string; roles: readonly string[]; localGroups: readonly number[]; /** The names of those groups, for saying where the privilege really goes. */ localGroupNames?: readonly string[] }>;
}

export interface SetupInput {
	/** Whether to make the write user, and which features it is for. Empty: only the read-only user. */
	writeSets: readonly string[];
	/** TrueNAS 27 and later only: give the write user Full Admin, because some features can't be had in a smaller role. Ignored on older releases. */
	fullAdmin?: boolean;
}

export type StepKind = 'group' | 'user' | 'privilege' | 'key';
export type StepAction = 'create' | 'reuse' | 'blocked';

export interface SetupStep {
	who: SetupWho;
	kind: StepKind;
	/** The object's name (for a key: the user it belongs to). */
	name: string;
	action: StepAction;
	/** One sentence for the person: what will happen, or why it can't. */
	detail: string;
}

export interface SetupPlan {
	/** False when anything blocks. */
	ok: boolean;
	/** Reasons it can't go ahead (a blocked step, or the administrator can't do this). */
	problems: string[];
	/** Things worth knowing that do not stop it. */
	warnings: string[];
	steps: SetupStep[];
	writer: boolean;
	/** The roles the write user's privilege gets (empty without a write user). */
	writerRoles: string[];
	/** TrueNAS takes only predefined group roles here. */
	predefinedOnly: boolean;
	/** The write user is to get Full Admin (chosen, on 27 and later). */
	fullAdmin: boolean;
}

/** Whether an administrator can create users, groups, privileges and API keys. */
export function adminCanSetUp(roles: readonly string[]): boolean {
	return roles.includes('FULL_ADMIN') || ['ACCOUNT_WRITE', 'PRIVILEGE_WRITE', 'API_KEY_WRITE'].every((r) => roles.includes(r));
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** The second privilege of the write user on TrueNAS 27, for roles the first (made on an older release, of individual roles) does not hold. */
export const SECOND_WRITER_PRIVILEGE = 'Remora writes (TrueNAS 27)';

function planSecondPrivilege(who: SetupWho, wantedRoles: readonly string[], state: ServerState, groupId: number | undefined, steps: SetupStep[], warnings: string[], legacy: boolean): void {
	const n = SETUP_NAMES[who];
	const name = SECOND_WRITER_PRIVILEGE;
	if (legacy) warnings.push(`The existing privilege "${n.privilege}" still holds individual roles, which TrueNAS 27 deprecates (it raises an alert, and TrueNAS no longer lets such a privilege be edited). Remora does not change it; what it grants keeps working.`);
	const second = state.privileges.find((p) => p.name === name);
	if (!second) {
		steps.push({ who, kind: 'privilege', name, action: 'create', detail: `Create a second privilege "${name}" for ${n.group}: ${wantedRoles.join(', ')}. It adds to "${n.privilege}", which is left as it is.` });
		return;
	}
	const stray = second.roles.filter((r) => !PREDEFINED_ROLES.includes(r));
	if (stray.length) steps.push({ who, kind: 'privilege', name, action: 'blocked', detail: `The privilege "${name}" exists and holds roles Remora never uses (${stray.slice(0, 4).join(', ')}). Remora does not change it: fix it in TrueNAS.` });
	else if (groupId === undefined || !second.localGroups.includes(groupId)) steps.push({ who, kind: 'privilege', name, action: 'blocked', detail: `The privilege "${name}" exists but is ${second.localGroupNames?.length ? `given to ${second.localGroupNames.join(', ')}` : 'not given to any group'}, not to ${n.group}. Remora does not change it: correct it, or delete it, in TrueNAS (Credentials, Privileges).` });
	else {
		steps.push({ who, kind: 'privilege', name, action: 'reuse', detail: `The privilege "${name}" exists already and is left as it is.` });
		const lacks = wantedRoles.filter((r) => !second.roles.includes(r) && !second.roles.includes('FULL_ADMIN'));
		if (lacks.length) warnings.push(`The existing privilege "${name}" lacks ${lacks.join(', ')}, so the features that need it will not work. Remora does not change it.`);
	}
}

function planOne(who: SetupWho, wantedRoles: readonly string[], state: ServerState, steps: SetupStep[], warnings: string[], fullAdminChosen = false): void {
	const n = SETUP_NAMES[who];
	const group = state.groups.find((g) => g.name === n.group);
	const user = state.users.find((u) => u.username === n.user);
	const priv = state.privileges.find((p) => p.name === n.privilege);

	if (!group) steps.push({ who, kind: 'group', name: n.group, action: 'create', detail: `Create the group ${n.group}.` });
	else if (group.builtin) steps.push({ who, kind: 'group', name: n.group, action: 'blocked', detail: `${n.group} exists but is a built-in group; Remora does not use those.` });
	else steps.push({ who, kind: 'group', name: n.group, action: 'reuse', detail: `${n.group} exists already and is left as it is.` });

	if (!user) steps.push({ who, kind: 'user', name: n.user, action: 'create', detail: `Create the user ${n.user}: no password, no shell, no home folder, no SMB access.` });
	else if (!user.local || user.builtin) steps.push({ who, kind: 'user', name: n.user, action: 'blocked', detail: `${n.user} exists but is not a plain local account (it comes from a directory service or is built in).` });
	else if (group && !group.builtin && !user.memberOf.includes(group.id)) steps.push({ who, kind: 'user', name: n.user, action: 'blocked', detail: `${n.user} exists but is not in ${n.group}, so the privilege would not reach it. Remora does not change existing users.` });
	else steps.push({ who, kind: 'user', name: n.user, action: 'reuse', detail: `${n.user} exists already and is left as it is; it only gets a new API key.` });

	const groupId = group?.id;
	if (!priv) steps.push({ who, kind: 'privilege', name: n.privilege, action: 'create', detail: `Create the privilege "${n.privilege}" for ${n.group}: ${wantedRoles.join(', ')}.` });
	else {
		const allowed = who === 'reader' ? (r: string) => r === 'READONLY_ADMIN' || /_READ$/.test(r) : (r: string) => KNOWN_WRITE_ROLES.has(r) || IMPLIED_OK.test(r) || (fullAdminChosen && r === 'FULL_ADMIN');
		const stray = priv.roles.filter((r) => !allowed(r));
		const missing = wantedRoles.filter((r) => !priv.roles.includes(r));
		const forOtherGroup = groupId === undefined || !priv.localGroups.includes(groupId);
		if (stray.length) steps.push({ who, kind: 'privilege', name: n.privilege, action: 'blocked', detail: `The privilege "${n.privilege}" exists and holds roles Remora never uses (${stray.slice(0, 4).join(', ')}${stray.length > 4 ? ', …' : ''}). Remora does not change it: fix it in TrueNAS or give the key to someone else.` });
		else if (forOtherGroup) steps.push({ who, kind: 'privilege', name: n.privilege, action: 'blocked', detail: `The privilege "${n.privilege}" exists but is ${priv.localGroupNames?.length ? `given to ${priv.localGroupNames.join(', ')}` : 'not given to any group'}, not to ${n.group}${groupId === undefined ? ' (which does not exist yet)' : ''}. Remora does not change it: correct it, or delete it, in TrueNAS (Credentials, Privileges).` });
		else {
			steps.push({ who, kind: 'privilege', name: n.privilege, action: 'reuse', detail: `The privilege "${n.privilege}" exists already and is left as it is.` });
			const predefinedWriter = state.predefinedOnly === true && who === 'writer';
			const legacy = predefinedWriter && priv.roles.some((r) => !PREDEFINED_ROLES.includes(r));
			if (predefinedWriter && wantedRoles.length && (legacy || missing.length)) {
				// TrueNAS 27 can neither take individual roles into a privilege nor edit one that holds them, and Remora never edits what exists:
				// what is missing goes into a second privilege for the same group (a user's roles are the union of its privileges)
				planSecondPrivilege(who, wantedRoles, state, groupId, steps, warnings, legacy);
			} else if (!predefinedWriter) {
				if (missing.length && !sameSet(priv.roles, wantedRoles)) warnings.push(`The existing privilege "${n.privilege}" lacks ${missing.join(', ')}, so the features that need them will not work. Remora does not change it.`);
			}
			if (!predefinedWriter) {
				const extra = priv.roles.filter((r) => !wantedRoles.includes(r) && !IMPLIED_OK.test(r));
				if (extra.length) warnings.push(`The existing privilege "${n.privilege}" also holds ${extra.join(', ')}, which you did not pick for this server.`);
			}
		}
	}
	steps.push({ who, kind: 'key', name: n.user, action: 'create', detail: `Create an API key for ${n.user}. Remora keeps it and shows it to no one.` });
}

/** What setting up would do on a server in this state. Never touches what exists: it only creates what is missing. */
export function planSetup(state: ServerState, input: SetupInput): SetupPlan {
	const steps: SetupStep[] = [];
	const warnings: string[] = [];
	const problems: string[] = [];
	if (!adminCanSetUp(state.adminRoles)) {
		problems.push('That administrator cannot create users, groups, privileges and API keys. Use a full administrator (such as truenas_admin), or one that holds Account Write, Privilege Write and API Key Write.');
	}
	const pre = state.predefinedOnly === true;
	const full = pre && input.fullAdmin === true;
	const wr = writerRoles(input.writeSets, pre, full);
	const wantedWriteRoles = wr.roles;
	if (full && wr.roles.length) warnings.push("The write user gets Full Admin, as you chose: TrueNAS 27 has no smaller role for apps, pool changes, scrub schedules, update installs, user administration or deleting datasets and snapshots. The key can then do anything in TrueNAS; only Remora's own list of allowed methods (and the audit log) stops it from doing more than the pages offer. Keep the key out of anyone's hands.");
	else if (pre) {
		if (wr.unavailable.length) warnings.push(`TrueNAS 27 lets a privilege hold only the predefined roles (Full Admin, Read-Only Admin, Sharing Admin, Replication Admin), so these cannot be given to Remora's write user, which never gets Full Admin: ${wr.unavailable.map((u) => u.label).join('; ')}. They stay read-only here.`);
		for (const p of wr.partial) warnings.push(`${p.set.label}: this will work except ${p.lacks}.`);
		if (wantedWriteRoles.length) warnings.push(`Sharing Admin and Replication Admin allow more than Remora uses (Sharing Admin: every share type, FTP, S3 and WebShare shares, datasets and file permissions; Replication Admin: replication tasks and SSH credentials). Remora's own method list is what holds the line.`);
	}
	planOne('reader', READ_ROLES, state, steps, warnings);
	const writer = wantedWriteRoles.length > 0;
	if (writer) planOne('writer', wantedWriteRoles, state, steps, warnings, full);
	for (const s of steps) if (s.action === 'blocked') problems.push(s.detail);
	return { ok: problems.length === 0, problems, warnings, steps, writer, writerRoles: wantedWriteRoles, predefinedOnly: pre, fullAdmin: full && writer };
}
