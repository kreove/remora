import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { blockedByInfo, blockedReason, describeChange, parsePermissionInput, setPermissions } from './file-permissions.ts';
import { InputError } from './shares.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

describe('permission input', () => {
	it('takes a path with a mode, an owner, a group or any of them', () => {
		expect(parsePermissionInput({ path: '/minivault/remora-scratch', mode: '775', user: 'nfs_user', group: 'nfs_users' })).toEqual({
			path: '/minivault/remora-scratch',
			mode: '775',
			user: 'nfs_user',
			group: 'nfs_users',
			recursive: false
		});
		expect(parsePermissionInput({ path: '/minivault/a/b.txt', mode: '640' })).toEqual({ path: '/minivault/a/b.txt', mode: '640', recursive: false });
		expect(parsePermissionInput({ path: '/vault/media', user: '1000', recursive: true })).toEqual({ path: '/vault/media', user: '1000', recursive: true });
		expect(parsePermissionInput({ path: '/vault/media', group: 'AD\\media-admins' }).group).toBe('AD\\media-admins');
		expect(parsePermissionInput({ path: '/vault/media', user: 'kim@doman.dk' }).user).toBe('kim@doman.dk');
	});

	it('ignores empty owner fields but needs something to change', () => {
		expect(parsePermissionInput({ path: '/v/a', mode: '755', user: '  ', group: '' })).toEqual({ path: '/v/a', mode: '755', recursive: false });
		expect(() => parsePermissionInput({ path: '/v/a' })).toThrow(/Nothing to change/);
		expect(() => parsePermissionInput({ path: '/v/a', user: '', group: '', mode: '' })).toThrow(/Nothing to change/);
	});

	it('only takes the nine rwx bits: no setuid, setgid or sticky, no symbolic modes', () => {
		for (const mode of ['4755', '2775', '1777', '8', '78', '999', 'rwx', 'u+x', '0755', '755 ', 755]) {
			expect(() => parsePermissionInput({ path: '/v/a', mode })).toThrow(/three octal digits/);
		}
	});

	it('refuses odd names, extra fields and a non-boolean recursive', () => {
		for (const user of ['a b', 'a;b', '$(id)', '../x', '-r', 'x'.repeat(70)]) expect(() => parsePermissionInput({ path: '/v/a', user })).toThrow(InputError);
		expect(() => parsePermissionInput({ path: '/v/a', mode: '755', stripacl: true })).toThrow(/Not accepted here: stripacl/);
		expect(() => parsePermissionInput({ path: '/v/a', mode: '755', traverse: true })).toThrow(/Not accepted here: traverse/);
		expect(() => parsePermissionInput({ path: '/v/a', mode: '755', recursive: 'yes' })).toThrow(/recursive/);
	});

	it('leaves the root, the pools and system datasets alone, and never accepts a path that climbs out', () => {
		expect(() => parsePermissionInput({ path: '/', mode: '755' })).toThrow(/root/);
		expect(() => parsePermissionInput({ path: '/minivault', mode: '755' })).toThrow(/pool/);
		expect(() => parsePermissionInput({ path: '/vault/.system', mode: '755' })).toThrow(/system dataset/);
		expect(() => parsePermissionInput({ path: '/vault/ix-apps/x', mode: '755' })).toThrow(/system dataset/);
		expect(() => parsePermissionInput({ path: '/vault/../etc', mode: '755' })).toThrow();
		expect(() => parsePermissionInput({ path: 'vault/a', mode: '755' })).toThrow();
		expect(blockedReason('/minivault/remora-scratch')).toBeNull();
	});
});

describe('what TrueNAS says about the path', () => {
	it('refuses shortcuts, items with an ACL, and anything but files and folders', () => {
		expect(blockedByInfo({ type: 'FILE', acl: false })).toBeNull();
		expect(blockedByInfo({ type: 'DIRECTORY', acl: false })).toBeNull();
		expect(blockedByInfo({ type: 'SYMLINK', acl: false })).toMatch(/shortcut/);
		expect(blockedByInfo({ type: 'DIRECTORY', acl: true })).toMatch(/ACL/);
		expect(blockedByInfo({ type: 'OTHER', acl: false })).toMatch(/Only files and folders/);
	});

	it('describes a change for the audit log, with the values (they are not secrets)', () => {
		expect(describeChange({ path: '/m/s', mode: '775', user: 'nfs_user', group: 'nfs_users', recursive: true })).toBe('permissions of /m/s: mode 775, owner nfs_user:nfs_users, everything inside');
		expect(describeChange({ path: '/m/s', group: 'wheel', recursive: false })).toBe('permissions of /m/s: owner (same):wheel');
	});
});

describe('the allowlists', () => {
	it('allows setperm and chown on the write connection only, and stat for reading; never ACL templates or ZFS attributes', () => {
		for (const m of ['filesystem.setperm', 'filesystem.chown']) {
			expect(isWriteMethod(m)).toBe(true);
			expect(isReadMethod(m)).toBe(false);
		}
		expect(isReadMethod('filesystem.stat')).toBe(true);
		expect(isWriteMethod('filesystem.stat')).toBe(false);
		for (const m of ['filesystem.acltemplate.create', 'filesystem.acltemplate.update', 'filesystem.acltemplate.delete', 'filesystem.set_zfs_attributes', 'filesystem.put', 'filesystem.get']) {
			expect(isWriteMethod(m)).toBe(false);
			expect(isReadMethod(m)).toBe(false);
		}
	});
});

describe('permission changes against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: Array<{ method: string; target: string; outcome: string }>;

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('filesystem.setperm', () => 4101);
		server.handlers.set('filesystem.chown', () => 4102);
		conn = new TrueNASConnection({ url: server.url, apiKey: 'write-key', allowInsecureTransport: true, isMethodAllowed: isWriteMethod, allowlistName: 'write', logger: quiet });
		conn.start();
		await conn.waitUntilReady(2000);
		writer = new Writer({ client: conn, authConfigured: true });
		audit = [];
		setAuditSink((l) => audit.push(JSON.parse(l.slice(8))));
	});

	afterEach(async () => {
		await conn.stop();
		await server.close();
		setAuditSink((l) => console.log(l));
	});

	it('sets mode and owner with setperm on the /mnt path, inside the dataset, never stripping an ACL', async () => {
		const run = await setPermissions(writer, actor, { path: '/minivault/remora-scratch', mode: '775', user: 'nfs_user', group: '1000', recursive: false });
		expect(run.jobId).toBe(4101);
		expect(server.calls.at(-1)).toEqual({
			method: 'filesystem.setperm',
			params: [{ path: '/mnt/minivault/remora-scratch', mode: '775', user: 'nfs_user', gid: 1000, options: { recursive: false, traverse: false, stripacl: false } }]
		});
		expect(audit.map((e) => e.outcome)).toEqual(['requested', 'started']);
		expect(audit[0]!.target).toBe('permissions of /minivault/remora-scratch: mode 775, owner nfs_user:1000');
	});

	it('uses chown when only the owner or group changes, so the mode is left alone', async () => {
		await setPermissions(writer, actor, { path: '/minivault/a', group: 'nfs_users', recursive: true });
		expect(server.calls.at(-1)).toEqual({
			method: 'filesystem.chown',
			params: [{ path: '/mnt/minivault/a', group: 'nfs_users', options: { recursive: true, traverse: false } }]
		});
	});

	it('records a TrueNAS refusal as failed', async () => {
		server.handlers.set('filesystem.setperm', () => {
			throw Object.assign(new Error('Not authorized'), { code: -32001 });
		});
		await expect(setPermissions(writer, actor, { path: '/minivault/a', mode: '700', recursive: false })).rejects.toThrow();
		expect(audit.map((e) => e.outcome)).toEqual(['requested', 'failed']);
	});
});
