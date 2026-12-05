import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { groupAssignBlocked, groupAssignBlockedIn, userManageBlocked, type AccountsResponse } from '../accounts.ts';
import { setAuditSink } from './audit.ts';
import { toAccounts } from './accounts.ts';
import { InputError } from './shares.ts';
import {
	Blocked,
	createUser,
	deleteUser,
	parseCreateUserInput,
	parseDeleteUserInput,
	parseUpdateUserInput,
	planCreate,
	planDelete,
	planUpdate,
	updateUser
} from './user-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const grp = (id: number, gid: number, name: string, extra: Record<string, unknown> = {}) => ({ id, gid, name, builtin: false, local: true, immutable: false, smb: false, roles: [], users: [], sudo_commands: [], sudo_commands_nopasswd: [], ...extra });
const usr = (id: number, uid: number, username: string, primary: string, extra: Record<string, unknown> = {}) => ({
	id,
	uid,
	username,
	home: '/var/empty',
	shell: '/usr/sbin/nologin',
	full_name: username,
	builtin: false,
	smb: false,
	group: { id: 0, bsdgrp_group: primary },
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
	last_password_change: null,
	password_age: 3,
	password_change_required: false,
	roles: [],
	api_keys: [],
	...extra
});

/** The shape of file03's accounts: sharing accounts, an admin, the Remora keys, a directory user. */
const accounts: AccountsResponse = toAccounts(
	[
		usr(72, 1000, 'nfs_user', 'nfs_users', { password_disabled: true, groups: [130] }),
		usr(73, 3001, 'smb_access', 'smb_access', { smb: true }),
		usr(70, 950, 'truenas_admin', 'truenas_admin', { shell: '/usr/bin/bash', roles: ['FULL_ADMIN'], sudo_commands: ['ALL'], api_keys: [1] }),
		usr(75, 3002, 'remora-writer', 'remora-writer', { roles: ['DATASET_WRITE'] }),
		usr(80, 4000, 'keyed', 'keyed', { api_keys: [9] }),
		usr(90, 20001, 'bob', 'AD users', { local: false }),
		usr(1, 0, 'root', 'root', { builtin: true, immutable: true, shell: '/usr/bin/zsh' }),
		usr(81, 4001, 'shell_user', 'shell_user', { shell: '/usr/bin/bash' })
	],
	[
		grp(111, 1000, 'nfs_users'),
		grp(112, 3001, 'smb_access'),
		grp(113, 3006, 'remora-readers', { roles: ['READONLY_ADMIN'] }),
		grp(114, 3004, 'remora-writers', { roles: ['DATASET_WRITE'] }),
		grp(120, 3100, 'media'),
		grp(121, 3101, 'sudoers', { sudo_commands: ['ALL'] }),
		grp(5, 544, 'builtin_administrators', { builtin: true, roles: ['FULL_ADMIN'] }),
		grp(6, 545, 'builtin_users', { builtin: true }),
		grp(130, 3200, 'archive'),
		grp(131, 950, 'truenas_admin'),
		grp(140, 1, 'AD users', { local: false })
	],
	0
);

const SECRET = 'correct horse battery';

describe('which accounts and groups Remora touches', () => {
	const user = (n: string) => accounts.users.find((u) => u.username === n)!;
	it('manages only local sharing accounts', () => {
		for (const n of ['nfs_user', 'smb_access', 'keyed']) expect(userManageBlocked(user(n))).toBeNull();
		expect(userManageBlocked(user('truenas_admin'))).toMatch(/administrator roles/);
		expect(userManageBlocked(user('remora-writer'))).toMatch(/administrator roles/);
		expect(userManageBlocked(user('bob'))).toMatch(/directory/);
		expect(userManageBlocked(user('root'))).toMatch(/system account/);
		expect(userManageBlocked(user('shell_user'))).toMatch(/shell/);
		expect(userManageBlocked({ ...user('nfs_user'), sshPassword: true })).toMatch(/SSH/);
		expect(userManageBlocked({ ...user('nfs_user'), sudoNoPasswd: ['ALL'] })).toMatch(/sudo/);
	});
	it('only adds to plain local groups', () => {
		const g = (n: string) => accounts.groups.find((x) => x.name === n)!;
		for (const n of ['media', 'archive', 'nfs_users']) expect(groupAssignBlocked(g(n))).toBeNull();
		expect(groupAssignBlocked(g('remora-writers'))).toMatch(/roles/);
		expect(groupAssignBlocked(g('sudoers'))).toMatch(/sudo/);
		expect(groupAssignBlocked(g('builtin_users'))).toMatch(/system group/);
		expect(groupAssignBlocked(g('AD users'))).toMatch(/directory/);
	});
	it("does not offer an unmanaged account's own group", () => {
		const g = (n: string) => accounts.groups.find((x) => x.name === n)!;
		expect(groupAssignBlockedIn(g('truenas_admin'), accounts.users)).toMatch(/primary group of truenas_admin/);
		expect(groupAssignBlockedIn(g('nfs_users'), accounts.users)).toBeNull();
		expect(groupAssignBlockedIn(g('media'), accounts.users)).toBeNull();
		expect(() => planCreate(parseCreateUserInput({ username: 'newone', noPassword: true, groups: [131] }), accounts)).toThrow(/primary group of truenas_admin/);
		expect(() => planUpdate(parseUpdateUserInput({ id: 72, groups: [130, 131] }), accounts)).toThrow(/primary group of truenas_admin/);
	});
});

describe('user input', () => {
	it('takes a name, a password or none, and the few settings, nothing else', () => {
		expect(parseCreateUserInput({ username: 'alice', password: SECRET })).toMatchObject({ username: 'alice', fullName: 'alice', primaryGroup: 'new', groups: [], smb: false, uid: null, password: SECRET });
		expect(parseCreateUserInput({ username: 'svc', noPassword: true, fullName: 'Service', uid: 2000 })).toMatchObject({ password: null, fullName: 'Service', uid: 2000 });
		for (const extra of [{ shell: '/bin/bash' }, { sudo_commands: ['ALL'] }, { sshpubkey: 'x' }, { home: '/root' }, { roles: ['FULL_ADMIN'] }, { api_keys: [] }, { random_password: true }]) {
			expect(() => parseCreateUserInput({ username: 'a', noPassword: true, ...extra })).toThrow(/Not accepted here/);
		}
	});
	it('refuses bad names, passwords, UIDs and mixed-up choices', () => {
		for (const username of ['', 'a b', '-x', '.x', 'a/b', 'a:b', '123', 'x'.repeat(33), 'é']) expect(() => parseCreateUserInput({ username, noPassword: true })).toThrow(InputError);
		expect(() => parseCreateUserInput({ username: 'a' })).toThrow(/Set a password, or choose no password/);
		expect(() => parseCreateUserInput({ username: 'a', password: SECRET, noPassword: true })).toThrow(/not both/);
		expect(() => parseCreateUserInput({ username: 'a', password: 'short' })).toThrow(/at least 8/);
		expect(() => parseCreateUserInput({ username: 'a', password: 'x'.repeat(129) })).toThrow(/longer than 128/);
		expect(() => parseCreateUserInput({ username: 'a', password: 'abcdefgh\u0007' })).toThrow(/control/);
		expect(() => parseCreateUserInput({ username: 'a', noPassword: true, smb: true })).toThrow(/SMB access needs a password/);
		for (const uid of [0, 999, -1, 1.5, '1000', 2 ** 31]) expect(() => parseCreateUserInput({ username: 'a', noPassword: true, uid })).toThrow(/UID/);
		expect(() => parseCreateUserInput({ username: 'a', noPassword: true, fullName: 'a:b' })).toThrow(/colons/);
		expect(() => parseCreateUserInput({ username: 'a', noPassword: true, groups: [1, 1] })).toThrow(/twice/);
		expect(() => parseCreateUserInput({ username: 'a', noPassword: true, groups: ['x'] })).toThrow(InputError);
		expect(() => parseCreateUserInput(null)).toThrow(InputError);
	});
	it('updates only what it lists, and needs something to change', () => {
		expect(parseUpdateUserInput({ id: 72, fullName: 'NFS', smb: false, locked: true, groups: [120], password: SECRET })).toEqual({ id: 72, fullName: 'NFS', smb: false, locked: true, groups: [120], password: SECRET });
		expect(() => parseUpdateUserInput({ id: 72 })).toThrow(/Nothing to change/);
		for (const extra of [{ shell: '/bin/bash' }, { username: 'x' }, { group: 5 }, { sudo_commands: [] }, { password_disabled: true }, { sshpubkey: '' }]) {
			expect(() => parseUpdateUserInput({ id: 72, ...extra })).toThrow(/Not accepted here/);
		}
	});
	it('deletes with the name typed again', () => {
		expect(parseDeleteUserInput({ id: 72, confirm: 'nfs_user', deleteGroup: true })).toEqual({ id: 72, confirm: 'nfs_user', deleteGroup: true });
		expect(() => parseDeleteUserInput({ id: 72, confirm: 'x', recursive: true })).toThrow(/Not accepted here/);
	});
});

describe('create plan', () => {
	it('sends a no-login sharing account and nothing about sudo, SSH or keys', () => {
		const plan = planCreate(parseCreateUserInput({ username: 'alice', fullName: 'Alice A', password: SECRET, smb: true, groups: [120] }), accounts);
		expect(plan.params).toEqual({ username: 'alice', full_name: 'Alice A', group_create: true, groups: [120], smb: true, shell: '/usr/sbin/nologin', home: '/var/empty', home_create: false, password: SECRET, password_disabled: false });
		expect(plan.target).toBe('user alice');
		expect(plan.secrets).toEqual([SECRET]);
		for (const k of ['sudo_commands', 'sudo_commands_nopasswd', 'sshpubkey', 'ssh_password_enabled', 'email', 'userns_idmap', 'random_password', 'locked']) expect(plan.params).not.toHaveProperty(k);
	});
	it('can use an existing group as the primary one, and a UID', () => {
		const plan = planCreate(parseCreateUserInput({ username: 'nas2', noPassword: true, primaryGroup: 111, uid: 2000 }), accounts);
		expect(plan.params).toMatchObject({ group: 111, group_create: false, uid: 2000, password_disabled: true });
		expect(plan.params).not.toHaveProperty('password');
		expect(plan.secrets).toEqual([]);
	});
	it('refuses what already exists and groups that would give more than files', () => {
		const make = (extra: object) => () => planCreate(parseCreateUserInput({ username: 'newone', noPassword: true, ...extra }), accounts);
		expect(() => planCreate(parseCreateUserInput({ username: 'NFS_USER', noPassword: true }), accounts)).toThrow(/already a user/);
		expect(() => planCreate(parseCreateUserInput({ username: 'media', noPassword: true }), accounts)).toThrow(/already a group media/);
		expect(() => planCreate(parseCreateUserInput({ username: 'x', noPassword: true, uid: 1000 }), accounts)).toThrow(/UID 1000 belongs to nfs_user/);
		for (const g of [114, 113, 121, 5, 6, 140]) expect(make({ groups: [g] })).toThrow(Blocked);
		expect(make({ primaryGroup: 114 })).toThrow(/roles/);
		expect(make({ groups: [999] })).toThrow(/no longer there/);
		expect(make({ primaryGroup: 120, groups: [120] })).toThrow(/already its primary group/);
	});
});

describe('update plan', () => {
	it('sends only what changed, and says so without values', () => {
		const p = planUpdate(parseUpdateUserInput({ id: 73, fullName: 'SMB access', locked: true, password: SECRET }), accounts);
		expect(p.params).toEqual([73, { full_name: 'SMB access', locked: true, password: SECRET, password_disabled: false }]);
		expect(p.target).toBe('user smb_access (full name, locked, password)');
		expect(p.target).not.toContain(SECRET);
		expect(planUpdate(parseUpdateUserInput({ id: 73, smb: false }), accounts).target).toBe('user smb_access (SMB access)');
	});
	it('refuses an empty change', () => {
		expect(() => planUpdate(parseUpdateUserInput({ id: 73, smb: true, locked: false, fullName: 'smb_access' }), accounts)).toThrow(/Nothing to change/);
	});
	it('refuses accounts it does not manage, even for a password reset', () => {
		for (const id of [70, 75, 90, 1, 81]) expect(() => planUpdate(parseUpdateUserInput({ id, password: SECRET }), accounts)).toThrow(Blocked);
		expect(() => planUpdate(parseUpdateUserInput({ id: 999, locked: true }), accounts)).toThrow(/no longer there/);
	});
	it('keeps existing groups, and only adds fit ones', () => {
		// nfs_user is in archive (130); keeping it and adding media is fine, adding a role group is not
		expect(planUpdate(parseUpdateUserInput({ id: 72, groups: [130, 120] }), accounts).params[1]).toEqual({ groups: [130, 120] });
		expect(() => planUpdate(parseUpdateUserInput({ id: 72, groups: [130, 114] }), accounts)).toThrow(/roles/);
		expect(() => planUpdate(parseUpdateUserInput({ id: 72, groups: [6] }), accounts)).toThrow(/system group/);
		expect(() => planUpdate(parseUpdateUserInput({ id: 72, groups: [111] }), accounts)).toThrow(/primary group/);
		expect(planUpdate(parseUpdateUserInput({ id: 72, groups: [] }), accounts).params[1]).toEqual({ groups: [] });
		expect(() => planUpdate(parseUpdateUserInput({ id: 72, groups: [130] }), accounts)).toThrow(/Nothing to change/);
	});
	it('does not turn on SMB for an account with no password', () => {
		expect(() => planUpdate(parseUpdateUserInput({ id: 72, smb: true }), accounts)).toThrow(/needs a password/);
		expect(planUpdate(parseUpdateUserInput({ id: 72, smb: true, password: SECRET }), accounts).params[1]).toMatchObject({ smb: true, password: SECRET });
	});
});

describe('delete plan', () => {
	it('needs the name and no API keys, and never reaches accounts it does not manage', () => {
		expect(planDelete(parseDeleteUserInput({ id: 73, confirm: 'smb_access', deleteGroup: true }), accounts).params).toEqual([73, { delete_group: true }]);
		expect(planDelete(parseDeleteUserInput({ id: 73, confirm: 'smb_access' }), accounts).params).toEqual([73, { delete_group: false }]);
		expect(() => planDelete(parseDeleteUserInput({ id: 73, confirm: 'nope' }), accounts)).toThrow(/Type the username/);
		expect(() => planDelete(parseDeleteUserInput({ id: 80, confirm: 'keyed' }), accounts)).toThrow(/API key/);
		for (const [id, name] of [[70, 'truenas_admin'], [75, 'remora-writer'], [90, 'bob'], [1, 'root']] as const) expect(() => planDelete(parseDeleteUserInput({ id, confirm: name }), accounts)).toThrow(Blocked);
	});
	it("only deletes a group that is the user's own", () => {
		// nfs_user's primary group is nfs_users (shared, named differently): keep it
		expect(() => planDelete(parseDeleteUserInput({ id: 72, confirm: 'nfs_user', deleteGroup: true }), accounts)).toThrow(/not a group of its own/);
		expect(planDelete(parseDeleteUserInput({ id: 72, confirm: 'nfs_user', deleteGroup: false }), accounts).params[1]).toEqual({ delete_group: false });
	});
});

describe('the allowlist', () => {
	it('allows the three user writes on the write connection only, and not the rest of ACCOUNT_WRITE', () => {
		for (const m of ['user.create', 'user.update', 'user.delete']) {
			expect(isWriteMethod(m)).toBe(true);
			expect(isReadMethod(m)).toBe(false);
		}
		for (const m of ['group.create', 'group.update', 'group.delete', 'privilege.create', 'privilege.update', 'user.set_password', 'api_key.create', 'user.setup_local_administrator']) expect(isWriteMethod(m)).toBe(false);
		expect(isReadMethod('user.query')).toBe(true);
		expect(isReadMethod('group.query')).toBe(true);
	});
});

describe('user writes against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('user.create', () => ({ id: 200, unixhash: '$6$leak', smbhash: 'LEAK' }));
		server.handlers.set('user.update', () => ({ id: 73 }));
		server.handlers.set('user.delete', () => 73);
		conn = new TrueNASConnection({ url: server.url, apiKey: 'write-key', allowInsecureTransport: true, isMethodAllowed: isWriteMethod, allowlistName: 'write', logger: quiet });
		conn.start();
		await conn.waitUntilReady(2000);
		writer = new Writer({ client: conn, authConfigured: true });
		audit = [];
		setAuditSink((l) => audit.push(l));
	});
	afterEach(async () => {
		await conn.stop();
		await server.close();
		setAuditSink((l) => console.log(l));
	});

	it('creates with exactly the planned call, and audits no password', async () => {
		const plan = planCreate(parseCreateUserInput({ username: 'alice', password: SECRET, smb: true }), accounts);
		await createUser(writer, actor, plan);
		expect(server.calls.at(-1)).toEqual({ method: 'user.create', params: [plan.params] });
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok']);
		expect(audit.join('\n')).not.toContain(SECRET);
		expect(audit.at(-1)).toContain('"action":"create user","target":"user alice"');
	});

	it('updates and deletes by id, with the exact options', async () => {
		await updateUser(writer, actor, planUpdate(parseUpdateUserInput({ id: 73, locked: true }), accounts));
		expect(server.calls.at(-1)).toEqual({ method: 'user.update', params: [73, { locked: true }] });
		await deleteUser(writer, actor, planDelete(parseDeleteUserInput({ id: 73, confirm: 'smb_access', deleteGroup: true }), accounts));
		expect(server.calls.at(-1)).toEqual({ method: 'user.delete', params: [73, { delete_group: true }] });
		expect(audit.at(-1)).toContain('"target":"user smb_access and its group"');
	});

	it('keeps a password that TrueNAS echoes in an error out of the audit log and the thrown error', async () => {
		server.handlers.set('user.create', () => {
			throw new Error(`user_create.password: Input should be valid, input value: ${SECRET}`);
		});
		const plan = planCreate(parseCreateUserInput({ username: 'alice', password: SECRET }), accounts);
		const err = await createUser(writer, actor, plan).then(
			() => null,
			(e: Error & { reason?: string }) => e
		);
		expect(err).toBeInstanceOf(Error);
		expect(err!.message).not.toContain(SECRET);
		expect(err!.reason ?? '').not.toContain(SECRET);
		expect(err!.message).toContain('[hidden]');
		expect(audit.join('\n')).not.toContain(SECRET);
		expect(audit.at(-1)).toContain('"outcome":"failed"');
	});

	it('does not call TrueNAS when the audit entry cannot be written', async () => {
		setAuditSink(() => {
			throw new Error('disk full');
		});
		const before = server.calls.length;
		await expect(createUser(writer, actor, planCreate(parseCreateUserInput({ username: 'alice', noPassword: true }), accounts))).rejects.toThrow();
		expect(server.calls.length).toBe(before);
	});
});
