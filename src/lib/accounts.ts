/**
 * What the Users page shows: accounts and groups as TrueNAS reports them (local ones and, if the box is joined
 * to a directory, those too), with password hashes never present. Pure and shared by the server (which builds
 * the rows) and the page (which filters and explains them).
 */

import { ACL_NAME } from './acl.ts';

export interface UserRow {
	id: number;
	uid: number;
	username: string;
	fullName: string;
	/** An account TrueNAS itself needs (root, www-data...). */
	builtin: boolean;
	/** False: comes from a directory service (Active Directory...) and can't be changed on the box. */
	local: boolean;
	immutable: boolean;
	locked: boolean;
	smb: boolean;
	shell: string;
	home: string;
	email: string | null;
	primaryGroup: string;
	/** Names of the additional groups (not the primary one). */
	groups: string[];
	/** Roles through the user's groups, e.g. FULL_ADMIN. */
	roles: string[];
	passwordDisabled: boolean;
	passwordChangeRequired: boolean;
	passwordAgeDays: number | null;
	/** Epoch ms. */
	lastPasswordChange: number | null;
	twofactor: boolean;
	sshPassword: boolean;
	sudoCommands: string[];
	sudoNoPasswd: string[];
	apiKeys: number;
}

export interface GroupRow {
	id: number;
	gid: number;
	name: string;
	builtin: boolean;
	local: boolean;
	immutable: boolean;
	smb: boolean;
	roles: string[];
	/** Usernames of local members (TrueNAS doesn't list a directory group's members). */
	members: string[];
	/** The same members as user ids, as group.update takes them. */
	userIds: number[];
	sudoCommands: string[];
	sudoNoPasswd: string[];
}

export interface AccountsResponse {
	users: UserRow[];
	groups: GroupRow[];
	/** Epoch ms of the read. */
	at: number;
}

const NO_LOGIN = new Set(['', '/usr/sbin/nologin', '/sbin/nologin', '/usr/bin/nologin', '/bin/false', '/usr/bin/false', '/bin/nologin']);

/** Whether the account has a shell to log in to (SSH or console), as opposed to only sharing files. */
export function hasShell(user: Pick<UserRow, 'shell'>): boolean {
	return !NO_LOGIN.has(user.shell);
}

/** Roles that let an account change the box. READONLY_ADMIN and the *_READ roles only look. */
export function isAdminRole(role: string): boolean {
	if (role === 'READONLY_ADMIN') return false;
	return role === 'FULL_ADMIN' || /_(WRITE|DELETE|ADMIN|EXECUTE|MANAGE)$/.test(role);
}

export type NoteTone = 'bad' | 'warn' | 'info';
export interface AccountNote {
	tone: NoteTone;
	text: string;
}

/** What is worth a second look about an account, in plain words. Built-in accounts are left alone. */
export function userNotes(user: UserRow): AccountNote[] {
	const notes: AccountNote[] = [];
	if (user.locked) notes.push({ tone: 'info', text: 'Locked: it cannot log in.' });
	if (user.builtin) return notes;
	const admin = user.roles.filter(isAdminRole);
	if (user.roles.includes('FULL_ADMIN')) notes.push({ tone: 'warn', text: 'Full administrator of this box.' });
	else if (admin.length) notes.push({ tone: 'info', text: `Can change: ${admin.map(roleLabel).join(', ')}.` });
	if (user.sudoNoPasswd.length) notes.push({ tone: 'bad', text: `Can run ${user.sudoNoPasswd.includes('ALL') ? 'any command' : `${user.sudoNoPasswd.length} command(s)`} as root without a password.` });
	if (user.sudoCommands.length) notes.push({ tone: 'warn', text: `Can run ${user.sudoCommands.includes('ALL') ? 'any command' : `${user.sudoCommands.length} command(s)`} as root with a password.` });
	if (user.sshPassword && hasShell(user)) notes.push({ tone: 'warn', text: 'Can log in over SSH with a password.' });
	if (user.passwordChangeRequired) notes.push({ tone: 'info', text: 'Must change the password at the next login.' });
	if (!user.local) return notes;
	if (admin.length && !user.twofactor && !user.passwordDisabled) notes.push({ tone: 'info', text: 'Administrator without two-factor sign-in.' });
	return notes;
}

/** "SNAPSHOT_WRITE" → "snapshot write". */
export function roleLabel(role: string): string {
	return role.toLowerCase().replace(/_/g, ' ');
}

/** "3 years", "5 months", "12 days": how old a password is. */
export function ageText(days: number | null): string {
	if (days === null) return '–';
	if (days >= 730) return `${Math.floor(days / 365)} years`;
	if (days >= 60) return `${Math.floor(days / 30)} months`;
	return `${days} day${days === 1 ? '' : 's'}`;
}

/**
 * Why Remora won't change or delete this group (null: it will): the same groups it will put users in. A group with
 * roles or sudo, a system or directory group, or an account's own group that Remora doesn't manage is left alone.
 */
export function groupManageBlocked(group: GroupRow, users: readonly UserRow[]): string | null {
	return groupAssignBlockedIn(group, users);
}

/** What Remora creates accounts with: no login shell, no home. It manages accounts for sharing files, not logins. */
export const MANAGED_SHELL = '/usr/sbin/nologin';
export const MANAGED_HOME = '/var/empty';
/** UIDs below this belong to the system. */
export const MIN_UID = 1000;
export const MAX_UID = 2147483646;
export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 128;

/**
 * Why Remora won't change or delete this account (null: it will). It only manages local accounts that exist to
 * share files: no administrator roles, no sudo, no login shell, no SSH password. Those are changed in TrueNAS,
 * because changing them from here (a password reset, a group) could hand out control of the box.
 */
export function userManageBlocked(user: UserRow): string | null {
	if (!user.local) return 'It comes from a directory service; change it there.';
	if (user.builtin || user.immutable) return 'It is a system account.';
	if (user.roles.length) return 'It has administrator roles (through a group). Change it in TrueNAS.';
	if (user.sudoCommands.length || user.sudoNoPasswd.length) return 'It can use sudo. Change it in TrueNAS.';
	if (hasShell(user)) return 'It can log in to a shell. Remora only manages accounts for sharing files.';
	if (user.sshPassword) return 'SSH password login is on for it. Change it in TrueNAS.';
	return null;
}

/**
 * ...and a group that is the primary group of an account Remora doesn't manage (an administrator's own group, or
 * a Remora key's) is not offered either: its members would share that account's files.
 */
export function groupAssignBlockedIn(group: GroupRow, users: readonly UserRow[]): string | null {
	const base = groupAssignBlocked(group);
	if (base) return base;
	const owner = users.find((u) => u.primaryGroup === group.name && userManageBlocked(u));
	return owner ? `It is the primary group of ${owner.username}, an account Remora doesn't manage.` : null;
}

/** Why Remora won't put a user in this group (null: it will). A group with roles or sudo would give the user more than file access. */
export function groupAssignBlocked(group: GroupRow): string | null {
	if (!group.local) return 'It is a directory group.';
	if (group.builtin || group.immutable) return 'It is a system group.';
	if (group.roles.length) return 'It carries administrator roles.';
	if (group.sudoCommands.length || group.sudoNoPasswd.length) return 'It can use sudo.';
	return null;
}

export interface AclName {
	name: string;
	/** What helps tell it apart in a list: id, full name, where it comes from. */
	hint: string;
}

/** The users and groups an ACL entry can name, for the picker in the ACL editor. */
export interface AclNames {
	users: AclName[];
	groups: AclName[];
}

function origin(a: { local: boolean; builtin: boolean }): 'local' | 'directory' | 'system' {
	return a.builtin ? 'system' : a.local ? 'local' : 'directory';
}

const ORDER = { local: 0, directory: 1, system: 2 } as const;

/** Local accounts first, then directory ones, then the system's; only names the ACL editor can use. */
export function aclNames(accounts: Pick<AccountsResponse, 'users' | 'groups'>): AclNames {
	const sorted = <T extends { local: boolean; builtin: boolean }>(list: T[], name: (x: T) => string) =>
		list.filter((x) => ACL_NAME.test(name(x))).sort((a, b) => ORDER[origin(a)] - ORDER[origin(b)] || name(a).localeCompare(name(b)));
	return {
		users: sorted(accounts.users, (u) => u.username).map((u) => ({
			name: u.username,
			hint: [`uid ${u.uid}`, u.fullName && u.fullName !== u.username ? u.fullName : null, origin(u)].filter(Boolean).join(' · ')
		})),
		groups: sorted(accounts.groups, (g) => g.name).map((g) => ({ name: g.name, hint: [`gid ${g.gid}`, origin(g)].join(' · ') }))
	};
}
