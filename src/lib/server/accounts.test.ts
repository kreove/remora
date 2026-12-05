import { describe, expect, it } from 'vitest';
import { ageText, hasShell, isAdminRole, userNotes } from '../accounts.ts';
import { toAccounts } from './accounts.ts';

/** Trimmed from file03's user.query and group.query (2026-12-05), with the fields Remora selects. Names are the real ones. */
const group = (id: number, gid: number, name: string, extra: Record<string, unknown> = {}) => ({
	id,
	gid,
	name,
	builtin: false,
	local: true,
	immutable: false,
	smb: false,
	roles: [],
	users: [],
	sudo_commands: [],
	sudo_commands_nopasswd: [],
	...extra
});

const primary = (id: number, gid: number, name: string) => ({ id, bsdgrp_gid: gid, bsdgrp_group: name, bsdgrp_builtin: false, bsdgrp_sudo_commands: [], bsdgrp_sudo_commands_nopasswd: [], bsdgrp_smb: false, bsdgrp_userns_idmap: 0 });

const user = (id: number, uid: number, username: string, extra: Record<string, unknown> = {}) => ({
	id,
	uid,
	username,
	home: '/var/empty',
	shell: '/usr/sbin/nologin',
	full_name: username,
	builtin: false,
	smb: false,
	group: primary(100 + id, uid, username),
	groups: [] as number[],
	password_disabled: false,
	ssh_password_enabled: false,
	locked: false,
	sudo_commands: [],
	sudo_commands_nopasswd: [],
	email: null,
	local: true,
	immutable: false,
	twofactor_auth_configured: false,
	last_password_change: { $date: 1796000000000 },
	password_age: 12,
	password_change_required: false,
	roles: [],
	api_keys: [],
	...extra
});

const groups = [
	group(109, 950, 'truenas_admin', { users: [70] }),
	group(111, 1000, 'nfs_users', { users: [72, 75] }),
	group(120, 3006, 'remora-readers', { roles: ['READONLY_ADMIN'], users: [76] }),
	group(5, 5, 'AD users', { local: false })
];
const users = [
	user(76, 3003, 'remora-reader', { groups: [120], roles: ['READONLY_ADMIN'], api_keys: [1] }),
	user(70, 950, 'truenas_admin', { shell: '/usr/bin/bash', roles: ['FULL_ADMIN'], sudo_commands: ['ALL'], ssh_password_enabled: true, api_keys: [3, 4] }),
	user(72, 1000, 'nfs_user', { groups: [111, 109] })
];

describe('accounts', () => {
	const a = toAccounts(users, groups, 123);

	it('sorts by name and joins users and groups by id', () => {
		expect(a.at).toBe(123);
		expect(a.users.map((u) => u.username)).toEqual(['nfs_user', 'remora-reader', 'truenas_admin']);
		expect(a.groups.map((g) => g.name)).toEqual(['AD users', 'nfs_users', 'remora-readers', 'truenas_admin']);
		expect(a.groups.find((g) => g.name === 'nfs_users')!.members).toEqual(['nfs_user']);
		expect(a.groups.find((g) => g.name === 'remora-readers')!.members).toEqual(['remora-reader']);
		expect(a.groups.find((g) => g.name === 'AD users')!.local).toBe(false);
	});

	it('names the additional groups, without repeating the primary one, and counts API keys', () => {
		const nfs = a.users.find((u) => u.username === 'nfs_user')!;
		expect(nfs.primaryGroup).toBe('nfs_user');
		expect(nfs.groups).toEqual(['nfs_users', 'truenas_admin']);
		expect(a.users.find((u) => u.username === 'truenas_admin')!.apiKeys).toBe(2);
		expect(a.users.find((u) => u.username === 'remora-reader')!.roles).toEqual(['READONLY_ADMIN']);
	});

	it('reads the password change date, and passes on no password data', () => {
		const u = a.users[0]!;
		expect(u.lastPasswordChange).toBe(1796000000000);
		expect(u.passwordAgeDays).toBe(12);
		const withHashes = toAccounts([{ ...users[0], unixhash: '$6$secret', smbhash: 'ABCDEF', password_history: ['$6$old'], sshpubkey: 'ssh-ed25519 AAAA' }], [], 0);
		expect(JSON.stringify(withHashes)).not.toMatch(/secret|ABCDEF|\$6\$|AAAA/);
	});

	it('copes with nothing', () => {
		expect(toAccounts(null, undefined, 1)).toEqual({ users: [], groups: [], at: 1 });
		expect(toAccounts([{}], [{}], 1).users[0]!.username).toBe('');
	});
});

describe('account helpers', () => {
	const rows = toAccounts(users, groups, 0).users;
	const by = (n: string) => rows.find((u) => u.username === n)!;

	it('tells a login shell from none', () => {
		expect(hasShell(by('truenas_admin'))).toBe(true);
		expect(hasShell(by('nfs_user'))).toBe(false);
		expect(hasShell({ shell: '' })).toBe(false);
		expect(hasShell({ shell: '/bin/false' })).toBe(false);
	});

	it('tells roles that change things from roles that only look', () => {
		for (const r of ['FULL_ADMIN', 'SHARING_ADMIN', 'DATASET_WRITE', 'SNAPSHOT_DELETE']) expect(isAdminRole(r)).toBe(true);
		for (const r of ['READONLY_ADMIN', 'SNAPSHOT_READ', 'ACCOUNT_READ']) expect(isAdminRole(r)).toBe(false);
	});

	it('flags what is worth a look, and leaves system accounts alone', () => {
		const texts = userNotes(by('truenas_admin')).map((n) => n.text);
		expect(texts).toContain('Full administrator of this box.');
		expect(texts).toContain('Can run any command as root with a password.');
		expect(texts).toContain('Can log in over SSH with a password.');
		expect(texts).toContain('Administrator without two-factor sign-in.');
		expect(userNotes(by('nfs_user'))).toEqual([]);
		expect(userNotes({ ...by('truenas_admin'), builtin: true, locked: false })).toEqual([]);
		expect(userNotes({ ...by('nfs_user'), sudoNoPasswd: ['ALL'] }).map((n) => n.tone)).toEqual(['bad']);
		expect(userNotes({ ...by('nfs_user'), locked: true })[0]!.text).toMatch(/Locked/);
	});

	it('says how old a password is', () => {
		expect(ageText(null)).toBe('–');
		expect(ageText(1)).toBe('1 day');
		expect(ageText(12)).toBe('12 days');
		expect(ageText(90)).toBe('3 months');
		expect(ageText(800)).toBe('2 years');
	});
});

describe('names for the ACL picker', async () => {
	const { aclNames } = await import('../accounts.ts');
	const named = toAccounts(
		[
			user(1, 0, 'root', { builtin: true }),
			user(72, 1000, 'nfs_user', { full_name: 'NFS files' }),
			user(90, 20001, 'ADDOMAIN\\bob', { local: false, full_name: 'Bob B' }),
			user(91, 20002, 'bad:name', { local: false })
		],
		[group(5, 0, 'root', { builtin: true }), group(111, 1000, 'nfs_users'), group(140, 20000, 'ADDOMAIN\\domain users', { local: false })],
		0
	);

	it('lists local, then directory, then system accounts, with hints', () => {
		const n = aclNames(named);
		expect(n.users.map((u) => u.name)).toEqual(['nfs_user', 'ADDOMAIN\\bob', 'root']);
		expect(n.users[0]).toEqual({ name: 'nfs_user', hint: 'uid 1000 · NFS files · local' });
		expect(n.users[1]!.hint).toBe('uid 20001 · Bob B · directory');
		expect(n.groups.map((g) => g.name)).toEqual(['nfs_users', 'ADDOMAIN\\domain users', 'root']);
		expect(n.groups[2]!.hint).toBe('gid 0 · system');
	});

	it('leaves out names the editor could not use, and any other detail', () => {
		const n = aclNames(named);
		expect(n.users.some((u) => u.name === 'bad:name')).toBe(false);
		expect(JSON.stringify(n)).not.toMatch(/shell|roles|home|email|password/i);
	});
});
