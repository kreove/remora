import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { groupManageBlocked, type AccountsResponse } from '../accounts.ts';
import { toAccounts } from './accounts.ts';
import { setAuditSink } from './audit.ts';
import {
	createGroup,
	deleteGroup,
	parseCreateGroupInput,
	parseDeleteGroupInput,
	parseUpdateGroupInput,
	planCreateGroup,
	planDeleteGroup,
	planUpdateGroup,
	updateGroup
} from './group-writes.ts';
import { InputError } from './shares.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Blocked } from './user-writes.ts';
import { Writer } from './writer.ts';

const grp = (id: number, gid: number, name: string, extra: Record<string, unknown> = {}) => ({ id, gid, name, builtin: false, local: true, immutable: false, smb: false, roles: [], users: [] as number[], sudo_commands: [], sudo_commands_nopasswd: [], ...extra });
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

const accounts: AccountsResponse = toAccounts(
	[
		usr(72, 1000, 'nfs_user', 'nfs_users'),
		usr(73, 3001, 'smb_access', 'smb_access', { smb: true }),
		usr(70, 950, 'truenas_admin', 'truenas_admin', { shell: '/usr/bin/bash', roles: ['FULL_ADMIN'], sudo_commands: ['ALL'] }),
		usr(90, 20001, 'bob', 'AD users', { local: false }),
		usr(74, 4000, 'carol', 'carol')
	],
	[
		grp(111, 1000, 'nfs_users'),
		grp(112, 3001, 'smb_access'),
		grp(114, 3004, 'remora-writers', { roles: ['DATASET_WRITE'] }),
		grp(120, 3100, 'media', { users: [72, 73] }),
		grp(121, 3101, 'sudoers', { sudo_commands: ['ALL'] }),
		grp(122, 3102, 'shared', { users: [72, 70] }),
		grp(123, 3103, 'empty'),
		grp(131, 950, 'truenas_admin'),
		grp(150, 4000, 'carol'),
		grp(5, 544, 'builtin_administrators', { builtin: true, roles: ['FULL_ADMIN'], users: [70] }),
		grp(140, 1, 'AD users', { local: false })
	],
	0
);

describe('which groups Remora manages', () => {
	const g = (n: string) => accounts.groups.find((x) => x.name === n)!;
	it('manages plain local groups only', () => {
		for (const n of ['media', 'empty', 'shared', 'nfs_users']) expect(groupManageBlocked(g(n), accounts.users)).toBeNull();
		expect(groupManageBlocked(g('remora-writers'), accounts.users)).toMatch(/roles/);
		expect(groupManageBlocked(g('sudoers'), accounts.users)).toMatch(/sudo/);
		expect(groupManageBlocked(g('builtin_administrators'), accounts.users)).toMatch(/system group/);
		expect(groupManageBlocked(g('AD users'), accounts.users)).toMatch(/directory/);
		expect(groupManageBlocked(g('truenas_admin'), accounts.users)).toMatch(/primary group of truenas_admin/);
	});
	it('reads member ids', () => {
		expect(g('media').userIds).toEqual([72, 73]);
		expect(g('media').members).toEqual(['nfs_user', 'smb_access']);
	});
});

describe('group input', () => {
	it('takes a name, SMB, a GID and members, nothing else', () => {
		expect(parseCreateGroupInput({ name: 'family' })).toEqual({ name: 'family', smb: false, gid: null, users: [] });
		expect(parseCreateGroupInput({ name: 'family', smb: true, gid: 4000, users: [72] })).toEqual({ name: 'family', smb: true, gid: 4000, users: [72] });
		for (const extra of [{ sudo_commands: ['ALL'] }, { roles: ['FULL_ADMIN'] }, { sudo_commands_nopasswd: [] }, { userns_idmap: 'DIRECT' }, { builtin: true }]) {
			expect(() => parseCreateGroupInput({ name: 'x', ...extra })).toThrow(/Not accepted here/);
		}
	});
	it('refuses bad names, GIDs and member lists', () => {
		for (const name of ['', 'a b', '-x', '.x', 'a/b', '123', 'x'.repeat(33)]) expect(() => parseCreateGroupInput({ name })).toThrow(InputError);
		for (const gid of [0, 999, -1, 1.5, '1000']) expect(() => parseCreateGroupInput({ name: 'a', gid })).toThrow(/GID/);
		expect(() => parseCreateGroupInput({ name: 'a', users: [1, 1] })).toThrow(/twice/);
		expect(() => parseCreateGroupInput({ name: 'a', users: ['x'] })).toThrow(InputError);
		expect(() => parseCreateGroupInput(null)).toThrow(InputError);
	});
	it('updates only SMB and members, and needs a change', () => {
		expect(parseUpdateGroupInput({ id: 120, smb: true, users: [72] })).toEqual({ id: 120, smb: true, users: [72] });
		expect(() => parseUpdateGroupInput({ id: 120 })).toThrow(/Nothing to change/);
		for (const extra of [{ name: 'x' }, { sudo_commands: [] }, { gid: 5 }]) expect(() => parseUpdateGroupInput({ id: 120, users: [], ...extra })).toThrow(/Not accepted here/);
	});
	it('deletes with the name typed again', () => {
		expect(parseDeleteGroupInput({ id: 123, confirm: 'empty' })).toEqual({ id: 123, confirm: 'empty' });
		expect(() => parseDeleteGroupInput({ id: 123, confirm: 'empty', delete_users: true })).toThrow(/Not accepted here/);
	});
});

describe('create plan', () => {
	it('sends a plain group: name, SMB and members, no sudo', () => {
		const plan = planCreateGroup(parseCreateGroupInput({ name: 'family', smb: true, users: [72, 74], gid: 4500 }), accounts);
		expect(plan.params).toEqual({ name: 'family', smb: true, users: [72, 74], gid: 4500 });
		expect(plan.target).toBe('group family');
		expect(plan.params).not.toHaveProperty('sudo_commands');
	});
	it('refuses names and GIDs in use, and members Remora does not manage', () => {
		const make = (o: object) => () => planCreateGroup(parseCreateGroupInput({ name: 'newgrp', ...o }), accounts);
		expect(() => planCreateGroup(parseCreateGroupInput({ name: 'MEDIA' }), accounts)).toThrow(/already a group/);
		expect(make({ gid: 3100 })).toThrow(/GID 3100 belongs to media/);
		expect(make({ users: [70] })).toThrow(/administrator roles/);
		expect(make({ users: [90] })).toThrow(/directory/);
		expect(make({ users: [999] })).toThrow(/no longer there/);
	});
});

describe('update plan', () => {
	it('sends the new member list, and says what changed without values', () => {
		const p = planUpdateGroup(parseUpdateGroupInput({ id: 120, users: [72, 74], smb: true }), accounts);
		expect(p.params).toEqual([120, { smb: true, users: [72, 74] }]);
		expect(p.target).toBe('group media (SMB, members)');
	});
	it('keeps members it does not manage, even when they are not in the picked list', () => {
		// "shared" has nfs_user (72, managed) and truenas_admin (70, an administrator)
		expect(planUpdateGroup(parseUpdateGroupInput({ id: 122, users: [73] }), accounts).params[1]).toEqual({ users: [70, 73] });
		expect(planUpdateGroup(parseUpdateGroupInput({ id: 122, users: [] }), accounts).params[1]).toEqual({ users: [70] });
		expect(() => planUpdateGroup(parseUpdateGroupInput({ id: 122, users: [72] }), accounts)).toThrow(/Nothing to change/);
		// ...and an unmanaged member sent along does not matter
		expect(() => planUpdateGroup(parseUpdateGroupInput({ id: 122, users: [72, 70] }), accounts)).toThrow(/Nothing to change/);
	});
	it('refuses to add a user it does not manage, and groups it does not manage', () => {
		expect(() => planUpdateGroup(parseUpdateGroupInput({ id: 123, users: [70] }), accounts)).toThrow(/administrator roles/);
		expect(() => planUpdateGroup(parseUpdateGroupInput({ id: 123, users: [90] }), accounts)).toThrow(/directory/);
		for (const gid of [114, 121, 5, 140, 131]) expect(() => planUpdateGroup(parseUpdateGroupInput({ id: gid, users: [72] }), accounts)).toThrow(Blocked);
		expect(() => planUpdateGroup(parseUpdateGroupInput({ id: 999, smb: true }), accounts)).toThrow(/no longer there/);
	});
	it('reports no change', () => {
		expect(() => planUpdateGroup(parseUpdateGroupInput({ id: 120, users: [73, 72], smb: false }), accounts)).toThrow(/Nothing to change/);
	});
});

describe('delete plan', () => {
	it('needs the name, never deletes users, and keeps primary groups', () => {
		expect(planDeleteGroup(parseDeleteGroupInput({ id: 123, confirm: 'empty' }), accounts).params).toEqual([123, { delete_users: false }]);
		expect(() => planDeleteGroup(parseDeleteGroupInput({ id: 123, confirm: 'nope' }), accounts)).toThrow(/Type the group name/);
		expect(() => planDeleteGroup(parseDeleteGroupInput({ id: 111, confirm: 'nfs_users' }), accounts)).toThrow(/primary group of nfs_user/);
		expect(() => planDeleteGroup(parseDeleteGroupInput({ id: 150, confirm: 'carol' }), accounts)).toThrow(/primary group of carol/);
		for (const gid of [114, 121, 5, 140, 131]) expect(() => planDeleteGroup(parseDeleteGroupInput({ id: gid, confirm: 'x' }), accounts)).toThrow(Blocked);
	});
});

describe('the allowlist', () => {
	it('allows the three group writes on the write connection only, and not privileges', () => {
		for (const m of ['group.create', 'group.update', 'group.delete']) {
			expect(isWriteMethod(m)).toBe(true);
			expect(isReadMethod(m)).toBe(false);
		}
		for (const m of ['privilege.create', 'privilege.update', 'privilege.delete', 'group.delete_users']) expect(isWriteMethod(m)).toBe(false);
	});
});

describe('group writes against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('group.create', () => 200);
		server.handlers.set('group.update', () => 120);
		server.handlers.set('group.delete', () => 123);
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

	it('creates, updates and deletes with the exact calls, and audits each', async () => {
		await createGroup(writer, actor, planCreateGroup(parseCreateGroupInput({ name: 'family', users: [72] }), accounts));
		expect(server.calls.at(-1)).toEqual({ method: 'group.create', params: [{ name: 'family', smb: false, users: [72] }] });
		await updateGroup(writer, actor, planUpdateGroup(parseUpdateGroupInput({ id: 120, users: [72] }), accounts));
		expect(server.calls.at(-1)).toEqual({ method: 'group.update', params: [120, { users: [72] }] });
		await deleteGroup(writer, actor, planDeleteGroup(parseDeleteGroupInput({ id: 123, confirm: 'empty' }), accounts));
		expect(server.calls.at(-1)).toEqual({ method: 'group.delete', params: [123, { delete_users: false }] });
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok', 'requested', 'ok', 'requested', 'ok']);
		expect(audit.at(-1)).toContain('"action":"delete group","target":"group empty"');
	});

	it('does not call TrueNAS when the audit entry cannot be written', async () => {
		setAuditSink(() => {
			throw new Error('disk full');
		});
		const before = server.calls.length;
		await expect(createGroup(writer, actor, planCreateGroup(parseCreateGroupInput({ name: 'family' }), accounts))).rejects.toThrow();
		expect(server.calls.length).toBe(before);
	});
});
