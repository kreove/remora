import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { InputError } from './shares.ts';
import { nfsOptionsBlocked, parseNfsOptionsInput, runNfsOptions, toNfsOptions, type NfsAccountFacts } from './nfs-share-options.ts';
import { isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import { dropsSys, mappingOf, mappingProblem, mapsToRoot, updateFields, type NfsOptionsFacts } from '../nfs-share-options.ts';

// What 27.0.0 gave on file03 and file02 (2026-12-20): unset accounts are null or "", security [] (the default) or ["SYS"].
const raw = (over: Record<string, unknown> = {}) => ({
	id: 7,
	path: '/mnt/tank/rk-nfs',
	comment: '',
	ro: false,
	security: [],
	maproot_user: null,
	maproot_group: null,
	mapall_user: null,
	mapall_group: null,
	...over
});
const facts = (over: Partial<NfsOptionsFacts> = {}): NfsOptionsFacts => ({ ...(toNfsOptions(raw()) as NfsOptionsFacts), ...over });
const accounts: NfsAccountFacts = {
	users: [
		{ name: 'root', uid: 0 },
		{ name: 'nfs_user', uid: 1000 },
		{ name: 'AD\\bob', uid: 3001 }
	],
	groups: [
		{ name: 'wheel', gid: 0 },
		{ name: 'nfs_users', gid: 1000 }
	]
};
const body = (over: Record<string, unknown> = {}) => ({ id: 7, ...over });
const input = (over: Record<string, unknown>) => parseNfsOptionsInput(body(over));

describe('mapping as TrueNAS reports it', () => {
	it('reads null and empty strings as unset, and the two kinds apart', () => {
		expect(mappingOf({ maproot_user: '', maproot_group: '', mapall_user: null, mapall_group: null })).toEqual({ mode: 'none', user: null, group: null });
		expect(mappingOf({ maproot_user: 'root', maproot_group: 'root' })).toEqual({ mode: 'root', user: 'root', group: 'root' });
		expect(mappingOf({ mapall_user: 'nfs_user', mapall_group: 'nfs_users' })).toEqual({ mode: 'all', user: 'nfs_user', group: 'nfs_users' });
		expect(mappingOf({ mapall_user: 'nfs_user', maproot_user: 'root' }).mode).toBe('all');
	});
	it('needs a user or group for a mapping, and a sane name', () => {
		expect(mappingProblem({ mode: 'root', user: null, group: null })).toMatch(/Give the user/);
		expect(mappingProblem({ mode: 'all', user: 'a;b', group: null })).toMatch(/not a user name/);
		expect(mappingProblem({ mode: 'none', user: 'x', group: null })).toMatch(/takes no user/);
		expect(mappingProblem({ mode: 'all', user: null, group: 'nfs_users' })).toMatch(/together with a user/);
		expect(mappingProblem({ mode: 'root', user: null, group: 'nfs_users' })).toMatch(/together with a user/);
		expect(mappingProblem({ mode: 'all', user: 'nfs_user', group: null })).toBeNull();
		expect(mappingProblem({ mode: 'none', user: null, group: null })).toBeNull();
	});
	it('knows root by name or by id 0', () => {
		expect(mapsToRoot({ mode: 'all', user: 'root', group: null }, { user: null, group: null })).toBe(true);
		expect(mapsToRoot({ mode: 'root', user: null, group: 'wheel' }, { user: null, group: null })).toBe(true);
		expect(mapsToRoot({ mode: 'root', user: 'toor', group: null }, { user: 0, group: null })).toBe(true);
		expect(mapsToRoot({ mode: 'all', user: 'nfs_user', group: 'nfs_users' }, { user: 1000, group: 1000 })).toBe(false);
		expect(mapsToRoot({ mode: 'none', user: null, group: null }, { user: 0, group: 0 })).toBe(false);
	});
	it('says when a list stops plain clients (an empty list is SYS)', () => {
		expect(dropsSys([], ['KRB5'])).toBe(true);
		expect(dropsSys(['SYS'], ['KRB5P'])).toBe(true);
		expect(dropsSys(['SYS'], ['SYS', 'KRB5'])).toBe(false);
		expect(dropsSys([], [])).toBe(false);
		expect(dropsSys(['KRB5'], ['KRB5I'])).toBe(false);
	});
});

describe('toNfsOptions', () => {
	it('reads the real answer, and spots Remora\'s own exports', () => {
		expect(toNfsOptions(raw())).toEqual({ id: 7, path: '/mnt/tank/rk-nfs', filesExport: false, mapping: { mode: 'none', user: null, group: null }, security: [] });
		expect(toNfsOptions(raw({ comment: 'Remora: read-only export for the Files page' }))?.filesExport).toBe(true);
		expect(toNfsOptions(raw({ comment: 'Remora Files page (read-write, cluster nodes only)' }))?.filesExport).toBe(true);
		expect(toNfsOptions(raw({ security: ['SYS', 'KRB5'] }))?.security).toEqual(['SYS', 'KRB5']);
	});
	it('gives nothing when a needed field is missing or odd', () => {
		expect(toNfsOptions(raw({ security: undefined }))).toBeNull();
		expect(toNfsOptions(raw({ security: ['TLS'] }))).toBeNull();
		expect(toNfsOptions(raw({ id: '7' }))).toBeNull();
		expect(toNfsOptions(null)).toBeNull();
	});
});

describe('parseNfsOptionsInput', () => {
	it('takes a mapping, a security list and the ticks', () => {
		expect(input({ mapping: { mode: 'all', user: ' nfs_user ', group: 'nfs_users' }, security: ['KRB5', 'SYS'], acceptRoot: true })).toEqual({
			id: 7,
			mapping: { mode: 'all', user: 'nfs_user', group: 'nfs_users' },
			security: ['SYS', 'KRB5'],
			acceptRoot: true,
			acceptSecurityChange: false
		});
	});
	it('refuses every other key, here and inside the mapping', () => {
		for (const extra of [{ path: '/mnt/x' }, { networks: [] }, { hosts: ['a'] }, { ro: true }, { enabled: false }, { aliases: ['/x'] }, { expose_snapshots: true }, { maproot_user: 'root' }])
			expect(() => input({ security: ['SYS'], ...extra })).toThrow();
		expect(() => input({ mapping: { mode: 'all', user: 'a', uid: 0 } })).toThrow();
	});
	it('refuses a bad mode, a name that is not text, a mapping with nobody, bad or repeated flavours, and no change', () => {
		expect(() => input({ mapping: { mode: 'both', user: 'a' } })).toThrow(InputError);
		expect(() => input({ mapping: { mode: 'all', user: 5 } })).toThrow(InputError);
		expect(() => input({ mapping: { mode: 'all' } })).toThrow(/Give the user/);
		expect(() => input({ mapping: { mode: 'all', group: 'nfs_users' } })).toThrow(/together with a user/);
		expect(() => input({ security: ['TLS'] })).toThrow(InputError);
		expect(() => input({ security: ['SYS', 'SYS'] })).toThrow(/twice/);
		expect(() => input({ security: 'SYS' })).toThrow(InputError);
		expect(() => input({ acceptRoot: 'yes', security: ['SYS'] })).toThrow(InputError);
		expect(() => parseNfsOptionsInput({ mapping: { mode: 'none' } })).toThrow(/Pick a share/);
		expect(() => input({})).toThrow(/Nothing to change/);
	});
});

describe('nfsOptionsBlocked', () => {
	it('stops when the shares or accounts could not be read, or the share is gone', () => {
		expect(nfsOptionsBlocked(input({ security: ['SYS'] }), 'unreadable', accounts)).toMatch(/could not be read/);
		expect(nfsOptionsBlocked(input({ security: ['SYS'] }), null, accounts)).toMatch(/no such NFS share/);
		expect(nfsOptionsBlocked(input({ mapping: { mode: 'all', user: 'nfs_user' } }), facts(), null)).toMatch(/users and groups .* could not be read/);
		// a security-only change does not need the accounts
		expect(nfsOptionsBlocked(input({ security: ['SYS'] }), facts(), null)).toBeNull();
	});
	it("never touches Remora's own Files exports", () => {
		expect(nfsOptionsBlocked(input({ mapping: { mode: 'all', user: 'nfs_user' } }), facts({ filesExport: true }), accounts)).toMatch(/own exports/);
	});
	it('refuses a change that is none, in either spelling', () => {
		expect(nfsOptionsBlocked(input({ mapping: { mode: 'none' } }), facts(), accounts)).toBe('Nothing to change.');
		expect(nfsOptionsBlocked(input({ security: [] }), facts(), accounts)).toBe('Nothing to change.');
		const mapped = facts({ mapping: { mode: 'all', user: 'nfs_user', group: 'nfs_users' } });
		expect(nfsOptionsBlocked(input({ mapping: { mode: 'all', user: 'nfs_user', group: 'nfs_users' } }), mapped, accounts)).toBe('Nothing to change.');
	});
	it('wants the account to exist, in any case', () => {
		expect(nfsOptionsBlocked(input({ mapping: { mode: 'all', user: 'ghost' } }), facts(), accounts)).toMatch(/no user called ghost/);
		expect(nfsOptionsBlocked(input({ mapping: { mode: 'root', user: 'nfs_user', group: 'ghosts' } }), facts(), accounts)).toMatch(/no group called ghosts/);
		expect(nfsOptionsBlocked(input({ mapping: { mode: 'all', user: 'NFS_USER' } }), facts(), accounts)).toBeNull();
		expect(nfsOptionsBlocked(input({ mapping: { mode: 'all', user: 'AD\\bob' } }), facts(), accounts)).toBeNull();
	});
	it('needs the root tick for root by name, by wheel, and by uid 0 under another name', () => {
		expect(nfsOptionsBlocked(input({ mapping: { mode: 'all', user: 'root' } }), facts(), accounts)).toMatch(/hands the files to root/);
		expect(nfsOptionsBlocked(input({ mapping: { mode: 'root', user: 'nfs_user', group: 'wheel' } }), facts(), accounts)).toMatch(/hands the files to root/);
		expect(nfsOptionsBlocked(input({ mapping: { mode: 'root', user: 'root', group: 'wheel' }, acceptRoot: true }), facts(), accounts)).toBeNull();
		const toor: NfsAccountFacts = { users: [{ name: 'toor', uid: 0 }], groups: [] };
		expect(nfsOptionsBlocked(input({ mapping: { mode: 'all', user: 'toor' } }), facts(), toor)).toMatch(/hands the files to root/);
	});
	it('does not ask for the root tick again for an unrelated change on a share that already maps to root', () => {
		const rooted = facts({ mapping: { mode: 'root', user: 'root', group: 'root' } });
		expect(nfsOptionsBlocked(input({ security: ['SYS', 'KRB5'] }), rooted, accounts)).toBeNull();
	});
	it('needs the tick when the security list loses SYS', () => {
		expect(nfsOptionsBlocked(input({ security: ['KRB5'] }), facts(), accounts)).toMatch(/no longer includes SYS/);
		expect(nfsOptionsBlocked(input({ security: ['KRB5'], acceptSecurityChange: true }), facts(), accounts)).toBeNull();
		expect(nfsOptionsBlocked(input({ security: ['SYS', 'KRB5'] }), facts(), accounts)).toBeNull();
		expect(nfsOptionsBlocked(input({ security: ['KRB5I'] }), facts({ security: ['KRB5'] }), accounts)).toBeNull();
	});
	it('computes only what differs, clearing the other kind with null', () => {
		const rooted = facts({ mapping: { mode: 'root', user: 'root', group: 'root' }, security: ['SYS'] });
		expect(updateFields(rooted, { mapping: { mode: 'all', user: 'nfs_user', group: 'nfs_users' }, security: ['SYS'] })).toEqual({ maproot_user: null, maproot_group: null, mapall_user: 'nfs_user', mapall_group: 'nfs_users' });
		expect(updateFields(rooted, { mapping: { mode: 'none', user: null, group: null } })).toEqual({ maproot_user: null, maproot_group: null, mapall_user: null, mapall_group: null });
		expect(updateFields(rooted, { security: ['KRB5', 'SYS'] })).toEqual({ security: ['SYS', 'KRB5'] });
	});
});

describe('against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];
	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('sharing.nfs.update', (p) => p[1]);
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
	const actor = { id: 'oid-1', name: 'Kim' };
	const calls = () => server.calls.filter((c) => c.method.startsWith('sharing.nfs.')).map((c) => [c.method, c.params]);

	it('sends a new mapping as all four fields, and nothing else', async () => {
		await runNfsOptions(writer, actor, input({ mapping: { mode: 'all', user: 'nfs_user', group: 'nfs_users' } }), facts());
		expect(calls()).toEqual([['sharing.nfs.update', [7, { maproot_user: null, maproot_group: null, mapall_user: 'nfs_user', mapall_group: 'nfs_users' }]]]);
	});
	it('sends security alone as just that field', async () => {
		await runNfsOptions(writer, actor, input({ security: ['SYS', 'KRB5'] }), facts());
		expect(calls()).toEqual([['sharing.nfs.update', [7, { security: ['SYS', 'KRB5'] }]]]);
	});
	it('sends both together', async () => {
		await runNfsOptions(writer, actor, input({ mapping: { mode: 'root', user: 'nfs_user' }, security: ['SYS'] }), facts());
		expect(calls()).toEqual([['sharing.nfs.update', [7, { maproot_user: 'nfs_user', maproot_group: null, mapall_user: null, mapall_group: null, security: ['SYS'] }]]]);
	});
	it('audits requested first and names the new mapping and security', async () => {
		await runNfsOptions(writer, actor, input({ mapping: { mode: 'all', user: 'nfs_user', group: 'nfs_users' }, security: ['SYS', 'KRB5'] }), facts());
		const lines = audit.map((l) => JSON.parse(l.replace(/^\[audit\] /, '')));
		expect(lines.map((l) => l.outcome)).toEqual(['requested', 'ok']);
		expect(lines[0].target).toBe('change the access options of NFS share /mnt/tank/rk-nfs (mapping: everyone to nfs_user:nfs_users; security: SYS+KRB5)');
	});
});

describe('the allowlist', () => {
	it('uses the update that is already listed', () => {
		expect(isWriteMethod('sharing.nfs.update')).toBe(true);
	});
});
