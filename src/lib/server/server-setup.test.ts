import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink, AuditUnavailable } from './audit.ts';
import { auditSetupFailure, isRemoraKeyName, previewSetup, runSetup, SetupError, type OpenSession, type SetupRequest } from './server-setup.ts';
import { isBootstrapMethod, isReadMethod, isWriteMethod, MethodNotAllowed } from './truenas/allowlist.ts';
import { BootstrapError, BootstrapSession } from './truenas/bootstrap-session.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';

const PASSWORD = 'Sup3r-secret-admin-pw';
const OTP = '123456';
const actor = { id: 'u1', name: 'Kim' };
const request = (over: Partial<SetupRequest> = {}): SetupRequest => ({ host: 'nas2.lan', fingerprint: '', admin: { username: 'truenas_admin', password: PASSWORD }, writeSets: [], ...over });

describe('the setup allowlist', () => {
	it('is its own list: none of its creating methods is a read or a write method', () => {
		for (const m of ['privilege.create', 'api_key.create', 'api_key.delete', 'auth.login_ex']) {
			expect(isBootstrapMethod(m), m).toBe(true);
			expect(isReadMethod(m), m).toBe(false);
			expect(isWriteMethod(m), m).toBe(false);
		}
	});
	it('never lets a setup update anything, or delete anything but a key or a privilege it just made', () => {
		for (const m of ['user.update', 'user.delete', 'group.update', 'group.delete', 'privilege.update', 'api_key.update', 'pool.dataset.delete', 'pool.export']) expect(isBootstrapMethod(m), m).toBe(false);
		for (const m of ['api_key.delete', 'privilege.delete']) {
			expect(isBootstrapMethod(m), m).toBe(true);
			expect(isWriteMethod(m), m).toBe(false);
		}
	});
});

describe('against a fake TrueNAS', () => {
	let server: FakeTrueNAS;
	let lines: string[];
	let existing: { groups: unknown[]; users: unknown[]; privileges: unknown[] };
	let nextId: number;
	let adminRoles: string[];
	let failOn: string | null;
	// how this TrueNAS reads the groups of a privilege: by gid (27.0), by id (the API text), or wrongly whichever way (attaches a built-in group)
	let semantic: 'gid' | 'id' | 'neither';
	let gidFor: (id: number) => number;
	let groupsDb: Array<{ id: number; gid: number; name: string }>;
	let privDb: Array<{ id: number }>;

	const connect: OpenSession = (req) => BootstrapSession.open({ url: server.url, tls: {}, allowInsecureTransport: true, timeoutMs: 3000 }, req.admin);
	const calls = (m: string) => server.calls.filter((c) => c.method === m);
	const created = () => server.calls.map((c) => c.method).filter((m) => ['group.create', 'user.create', 'privilege.create', 'api_key.create'].includes(m));
	const auditEntries = () => lines.map((l) => JSON.parse(l.slice(l.indexOf('{'))) as { method: string; outcome: string; target: string; server?: string; error?: string });

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		lines = [];
		existing = { groups: [], users: [], privileges: [] };
		nextId = 100;
		adminRoles = ['FULL_ADMIN'];
		failOn = null;
		semantic = 'gid';
		gidFor = (id) => 3000 + id;
		// two built-in groups whose gids are the ids our groups get (100 and 103), as on file02
		groupsDb = [{ id: 5, gid: 100, name: 'messagebus' }, { id: 6, gid: 103, name: 'consul' }];
		privDb = [];
		setAuditSink((l) => lines.push(l));
		const h = server.handlers;
		h.set('auth.login_ex', ([data], client) => {
			const d = data as { mechanism: string; username: string; password: string };
			if (d.username === 'otp_admin') return { response_type: 'OTP_REQUIRED' };
			client.authenticated = d.username === 'truenas_admin' && d.password === PASSWORD;
			return client.authenticated ? { response_type: 'SUCCESS', authenticator: 'LEVEL_1' } : { response_type: 'AUTH_ERR' };
		});
		h.set('auth.login_ex_continue', ([data], client) => {
			client.authenticated = (data as { otp_token: string }).otp_token === OTP;
			return client.authenticated ? { response_type: 'SUCCESS', authenticator: 'LEVEL_2' } : { response_type: 'AUTH_ERR' };
		});
		h.set('auth.logout', () => true);
		h.set('auth.me', () => ({ pw_name: 'truenas_admin', privilege: { roles: { $set: adminRoles } } }));
		h.set('group.query', () => existing.groups);
		h.set('user.query', () => existing.users);
		h.set('privilege.query', () => existing.privileges);
		const make = (method: string) =>
			h.set(method, ([data]) => {
				if (failOn === method) throw new Error(`${method} refused for ${JSON.stringify(data).includes(PASSWORD) ? 'x' : 'a reason'}`);
				const id = nextId++;
				return method === 'api_key.create' ? { id, key: `${id}-key-text-${String(id).repeat(8)}`, name: (data as { name: string }).name } : { id, ...(data as object) };
			});
		for (const m of ['group.create', 'user.create', 'privilege.create', 'api_key.create']) make(m);
		h.set('api_key.delete', () => true);
		// as TrueNAS does: the name of an API key is unique on the whole server
		const keyNames = new Set<string>();
		h.set('api_key.create', ([data]) => {
			if (failOn === 'api_key.create') throw new Error('api_key.create refused');
			const d = data as { name: string; username: string };
			if (keyNames.has(d.name)) throw new Error('[EINVAL] api_key_create: name must be unique');
			keyNames.add(d.name);
			const id = nextId++;
			return { id, key: `${id}-key-text-${String(id).repeat(8)}`, name: d.name, username: d.username };
		});
		h.set('group.create', ([data]) => {
			if (failOn === 'group.create') throw new Error('group.create refused');
			const id = nextId++;
			groupsDb.push({ id, gid: gidFor(id), name: (data as { name: string }).name });
			return { id };
		});
		h.set('group.query', ([filters]) => {
			const f = JSON.stringify(filters);
			if (f.includes('"id","="')) return groupsDb.filter((g) => f.includes(`"=",${g.id}]`));
			return existing.groups;
		});
		h.set('privilege.create', ([data]) => {
			if (failOn === 'privilege.create') throw new Error('privilege.create refused for a reason');
			const d = data as { name: string; roles: string[]; local_groups: number[] };
			const given = d.local_groups.map((ref) => (semantic === 'neither' ? groupsDb[0] : groupsDb.find((g) => (semantic === 'gid' ? g.gid : g.id) === ref)));
			if (given.some((g) => !g)) throw new Error('[EINVAL] privilege_create.local_groups.0: Group does not exist');
			const id = nextId++;
			privDb.push({ id });
			return { id, name: d.name, roles: d.roles, local_groups: given };
		});
		h.set('privilege.delete', ([id]) => {
			privDb = privDb.filter((p) => p.id !== id);
			return true;
		});
	});
	afterEach(async () => {
		await server.close();
		setAuditSink((l) => console.log(l));
	});

	describe('the administrator login', () => {
		it('logs in with the password, and a wrong one is refused with words that name neither the account nor the password', async () => {
			const s = await BootstrapSession.open({ url: server.url, tls: {}, allowInsecureTransport: true }, { username: 'truenas_admin', password: PASSWORD });
			await s.close();
			expect(calls('auth.logout')).toHaveLength(1);
			const bad = await BootstrapSession.open({ url: server.url, tls: {}, allowInsecureTransport: true }, { username: 'truenas_admin', password: 'nope-wrong' }).catch((e) => e as BootstrapError);
			expect(bad).toBeInstanceOf(BootstrapError);
			expect((bad as BootstrapError).kind).toBe('auth');
			expect((bad as BootstrapError).message).toBe('The administrator name or password was not accepted.');
		});
		it('asks for the one-time code when the administrator has two-factor authentication, and uses it', async () => {
			const noCode = await BootstrapSession.open({ url: server.url, tls: {}, allowInsecureTransport: true }, { username: 'otp_admin', password: PASSWORD }).catch((e) => e as BootstrapError);
			expect((noCode as BootstrapError).kind).toBe('otp');
			const ok = await BootstrapSession.open({ url: server.url, tls: {}, allowInsecureTransport: true }, { username: 'otp_admin', password: PASSWORD, otp: OTP });
			await ok.close();
			const wrong = await BootstrapSession.open({ url: server.url, tls: {}, allowInsecureTransport: true }, { username: 'otp_admin', password: PASSWORD, otp: '000000' }).catch((e) => e as BootstrapError);
			expect((wrong as BootstrapError).message).toBe('The one-time code was not accepted.');
		});
		it('does not try again by itself after a refusal', async () => {
			await BootstrapSession.open({ url: server.url, tls: {}, allowInsecureTransport: true, timeoutMs: 1500 }, { username: 'truenas_admin', password: 'nope-wrong' }).catch(() => {});
			await new Promise((r) => setTimeout(r, 400));
			expect(calls('auth.login_ex')).toHaveLength(1);
		});
		it('refuses to send a login over plain text or without checking the certificate, and refuses any method that is not on its list', async () => {
			await expect(BootstrapSession.open({ url: server.url, tls: {} }, request().admin)).rejects.toThrow(/over TLS/);
			await expect(BootstrapSession.open({ url: server.url, tls: { insecure: true }, allowInsecureTransport: true }, request().admin)).rejects.toThrow(/certificate/);
			expect(server.calls).toHaveLength(0);
			const s = await BootstrapSession.open({ url: server.url, tls: {}, allowInsecureTransport: true }, request().admin);
			await expect(s.call('pool.dataset.delete', ['tank'])).rejects.toBeInstanceOf(MethodNotAllowed);
			await expect(s.call('user.update', [1, {}])).rejects.toBeInstanceOf(MethodNotAllowed);
			await s.close();
			expect(calls('pool.dataset.delete')).toHaveLength(0);
		});
	});

	describe('previewSetup', () => {
		it('says what would be created, creates nothing and logs out', async () => {
			const p = await previewSetup(request({ writeSets: ['shares'] }), connect);
			expect(p.adminUser).toBe('truenas_admin');
			expect(p.hostname).toBe('fake');
			expect(p.plan.ok).toBe(true);
			expect(p.plan.steps.map((s) => `${s.who}:${s.kind}:${s.action}`)).toContain('writer:privilege:create');
			expect(created()).toEqual([]);
			expect(calls('auth.logout')).toHaveLength(1);
		});
		it('blocks an administrator that cannot do this', async () => {
			adminRoles = ['READONLY_ADMIN'];
			const p = await previewSetup(request(), connect);
			expect(p.plan.ok).toBe(false);
			expect(created()).toEqual([]);
		});
	});

	describe('runSetup', () => {
		it('creates the read-only user with its group, privilege and key, in that order, and hands the key to commit', async () => {
			let committed: { readKey: string; writeKey: string | null } | null = null;
			const r = await runSetup(request(), actor, 'nas2', async (made) => void (committed = { readKey: made.readKey, writeKey: made.writeKey }), new Date('2026-12-07T14:05:09Z'), connect);
			expect(created()).toEqual(['group.create', 'user.create', 'privilege.create', 'api_key.create']);
			expect(calls('group.create')[0]!.params).toEqual([{ name: 'remora-readers', smb: false }]);
			expect(calls('user.create')[0]!.params[0]).toMatchObject({ username: 'remora-reader', group_create: true, groups: [100], password_disabled: true, shell: '/usr/sbin/nologin', smb: false, ssh_password_enabled: false, home_create: false });
			expect(calls('privilege.create')[0]!.params).toEqual([{ name: 'Remora reads', local_groups: [3100], ds_groups: [], roles: ['READONLY_ADMIN'], web_shell: false }]);
			expect(calls('api_key.create')[0]!.params).toEqual([{ name: 'remora-reader-20261207140509', username: 'remora-reader' }]);
			expect(r.readKey).toMatch(/key-text/);
			expect(r.writeKey).toBeNull();
			expect(committed).toEqual({ readKey: r.readKey, writeKey: null });
			expect(calls('auth.logout')).toHaveLength(1);
		});

		it('makes the write user with only the roles of the picked features, and both keys last', async () => {
			const r = await runSetup(request({ writeSets: ['shares', 'datasets'] }), actor, 'nas2', async () => {}, new Date(), connect);
			expect(created()).toEqual(['group.create', 'user.create', 'privilege.create', 'group.create', 'user.create', 'privilege.create', 'api_key.create', 'api_key.create']);
			const writes = calls('privilege.create')[1]!.params[0] as { name: string; roles: string[] };
			expect(writes.name).toBe('Remora writes');
			expect(writes.roles).toEqual(['SHARING_SMB_WRITE', 'SHARING_NFS_WRITE', 'DATASET_WRITE', 'DATASET_DELETE']);
			expect(r.writeKey).toMatch(/key-text/);
			expect(r.readKey).not.toBe(r.writeKey);
			// one name per key: TrueNAS refuses two keys of the same name anywhere on the server
			const names = calls('api_key.create').map((c) => (c.params[0] as { name: string }).name);
			expect(new Set(names).size).toBe(2);
			expect(names[0]).toMatch(/^remora-reader-/);
			expect(names[1]).toMatch(/^remora-writer-/);
		});

		it('changes nothing that exists and only adds keys to a user that is already there', async () => {
			existing = {
				groups: [{ id: 50, name: 'remora-readers', builtin: false }],
				users: [{ id: 60, username: 'remora-reader', local: true, builtin: false, group: { id: 61 }, groups: [50] }],
				privileges: [{ id: 70, name: 'Remora reads', roles: ['READONLY_ADMIN'], local_groups: [{ id: 50, gid: 3001 }] }]
			};
			const r = await runSetup(request(), actor, 'nas2', async () => {}, new Date(), connect);
			expect(created()).toEqual(['api_key.create']);
			expect(r.created).toEqual(['API key for remora-reader']);
		});

		it('creates nothing when something that exists is not what Remora would have made', async () => {
			existing = { groups: [], users: [{ id: 60, username: 'remora-reader', local: false, builtin: false, group: { id: 1 }, groups: [] }], privileges: [] };
			const err = await runSetup(request(), actor, 'nas2', async () => {}, new Date(), connect).catch((e) => e as SetupError);
			expect(err).toBeInstanceOf(SetupError);
			expect((err as SetupError).message).toMatch(/Nothing was created: .*not a plain local account/);
			expect(created()).toEqual([]);
		});

		it('audits every creation as requested then ok, on the new server, naming the administrator, never a password or a key', async () => {
			await runSetup(request(), actor, 'nas2', async () => {}, new Date(), connect);
			const entries = auditEntries();
			expect(entries.map((e) => `${e.method}:${e.outcome}`)).toEqual([
				'group.create:requested', 'group.create:ok', 'user.create:requested', 'user.create:ok', 'privilege.create:requested', 'privilege.create:ok', 'api_key.create:requested', 'api_key.create:ok'
			]);
			expect(entries.every((e) => e.server === 'nas2')).toBe(true);
			expect(entries[0]!.target).toBe('group remora-readers on nas2.lan (as administrator truenas_admin)');
			const text = lines.join('\n');
			expect(text).not.toContain(PASSWORD);
			expect(text).not.toMatch(/key-text/);
		});

		it('stops before creating anything when the audit log cannot be written', async () => {
			setAuditSink(() => {
				throw new AuditUnavailable('disk full');
			});
			const err = await runSetup(request(), actor, 'nas2', async () => {}, new Date(), connect).catch((e) => e as SetupError);
			expect((err as SetupError).message).toMatch(/Stopped: .*disk full/);
			expect(created()).toEqual([]);
		});

		it('says what was already made when a step fails, with TrueNAS\'s reason and no password', async () => {
			failOn = 'privilege.create';
			const err = (await runSetup(request(), actor, 'nas2', async () => {}, new Date(), connect).catch((e) => e as SetupError)) as SetupError;
			expect(err.message).toContain('Stopped at "privilege "Remora reads"');
			expect(err.message).toContain('a reason');
			expect(err.message).toContain('Already created: group remora-readers, user remora-reader.');
			expect(err.message).not.toContain(PASSWORD);
			expect(err.done).toEqual(['group remora-readers', 'user remora-reader']);
			expect(calls('api_key.create')).toHaveLength(0);
			expect(auditEntries().at(-1)).toMatchObject({ method: 'privilege.create', outcome: 'failed' });
		});

		it('deletes the keys it made when saving the server fails, so no working key is left behind', async () => {
			const err = (await runSetup(request({ writeSets: ['shares'] }), actor, 'nas2', async () => {
				throw new Error('could not save the servers file');
			}, new Date(), connect).catch((e) => e as SetupError)) as SetupError;
			expect(err.message).toContain('could not save the servers file');
			// group 100, user 101, privilege 102 and the same for the writer (103 to 105): the two keys are 106 and 107
			expect(calls('api_key.create')).toHaveLength(2);
			expect(calls('api_key.delete').map((c) => c.params[0])).toEqual([106, 107]);
			expect(auditEntries().filter((e) => e.method === 'api_key.delete').map((e) => e.outcome)).toEqual(['requested', 'ok', 'requested', 'ok']);
		});

		it('tells the person when a key it made could not be removed again', async () => {
			server.handlers.set('api_key.delete', () => {
				throw new Error('nope');
			});
			const err = (await runSetup(request(), actor, 'nas2', async () => {
				throw new Error('could not save the servers file');
			}, new Date(), connect).catch((e) => e as SetupError)) as SetupError;
			expect(err.message).toMatch(/API key for remora-reader could not be removed again: delete it in TrueNAS/);
		});

		describe('how this TrueNAS reads the groups of a privilege', () => {
			const givenTo = () => calls('privilege.create').map((c) => (c.params[0] as { local_groups: number[] }).local_groups[0]);

			it('asks by gid first, as TrueNAS 27.0 wants it, and keeps the privilege when it landed on Remora\'s group', async () => {
				await runSetup(request(), actor, 'nas2', async () => {}, new Date(), connect);
				expect(givenTo()).toEqual([3100]);
				expect(calls('privilege.delete')).toHaveLength(0);
				expect(privDb).toHaveLength(1);
			});

			it('tries the id when the number is no group by gid, and keeps that privilege', async () => {
				semantic = 'id';
				await runSetup(request(), actor, 'nas2', async () => {}, new Date(), connect);
				expect(givenTo()).toEqual([3100, 100]);
				expect(calls('privilege.delete')).toHaveLength(0);
				expect(privDb).toHaveLength(1);
			});

			it('deletes a privilege that landed on a built-in group, and tries the other reading (what happened on file02)', async () => {
				// this release reads ids, and our gid happens to be the id of the built-in group messagebus
				semantic = 'id';
				gidFor = () => 5;
				await runSetup(request(), actor, 'nas2', async () => {}, new Date(), connect);
				expect(givenTo()).toEqual([5, 100]);
				expect(calls('privilege.delete')).toHaveLength(1);
				expect(privDb).toHaveLength(1);
				const e = auditEntries().filter((x) => x.method === 'privilege.delete');
				expect(e.map((x) => x.outcome)).toEqual(['requested', 'ok']);
				expect(e[0]!.target).toContain('given to messagebus instead of remora-readers');
			});

			it('leaves nothing behind and says so when neither reading reaches Remora\'s group', async () => {
				semantic = 'neither';
				const err = (await runSetup(request(), actor, 'nas2', async () => {}, new Date(), connect).catch((e) => e as SetupError)) as SetupError;
				expect(err).toBeInstanceOf(SetupError);
				expect(err.message).toContain('gave the privilege "Remora reads" to messagebus instead of remora-readers, whichever way Remora asked');
				expect(calls('privilege.delete')).toHaveLength(2);
				expect(privDb).toHaveLength(0);
				expect(calls('api_key.create')).toHaveLength(0);
			});

			it('tells the person to delete it themselves when it cannot remove a mis-attached privilege', async () => {
				semantic = 'neither';
				server.handlers.set('privilege.delete', () => {
					throw new Error('nope');
				});
				const err = (await runSetup(request(), actor, 'nas2', async () => {}, new Date(), connect).catch((e) => e as SetupError)) as SetupError;
				expect(err.message).toContain('could not remove it again. Delete "Remora reads" in TrueNAS now: it gives its roles to messagebus');
			});
		});

		describe('when TrueNAS does not see the new membership yet', () => {
			const quick = { times: 4, delayMs: 5 };
			// the plan asks for all of Remora's names at once ("in"); the explanation after a refusal asks for one ("=")
			const isLookup = (filters: unknown) => JSON.stringify(filters).includes('"="');
			const notYet = () => {
				throw new Error('[EINVAL] api_key_create: User lacks privilege role membership.');
			};

			it('waits and tries the key again, and is audited once as requested then ok', async () => {
				let tries = 0;
				server.handlers.set('api_key.create', ([data]) => {
					if (++tries <= 2) return notYet();
					return { id: 300 + tries, key: `${tries}-key-text-${'x'.repeat(12)}`, name: (data as { name: string }).name };
				});
				const r = await runSetup(request(), actor, 'nas2', async () => {}, new Date(), connect, quick);
				expect(tries).toBe(3);
				expect(r.readKey).toMatch(/key-text/);
				expect(auditEntries().filter((e) => e.method === 'api_key.create').map((e) => e.outcome)).toEqual(['requested', 'ok']);
			});

			it('says what TrueNAS reports for the user when it keeps refusing, and removes nothing it did not make', async () => {
				server.handlers.set('api_key.create', notYet);
				server.handlers.set('user.query', ([filters]) => (isLookup(filters) ? [{ id: 60, username: 'remora-reader', local: true, builtin: false, roles: [], group: { id: 61 }, groups: [50] }] : []));
				server.handlers.set('privilege.query', ([filters]) => (isLookup(filters) ? [{ id: 70, name: 'Remora reads', roles: ['READONLY_ADMIN'], local_groups: [{ id: 99 }] }] : []));
				const err = (await runSetup(request(), actor, 'nas2', async () => {}, new Date(), connect, quick).catch((e) => e as SetupError)) as SetupError;
				expect(calls('api_key.create')).toHaveLength(5);
				expect(err.message).toContain('lacks privilege role membership');
				expect(err.message).toContain('remora-reader with no roles, in groups [61, 50]');
				expect(err.message).toContain('given to groups [99]');
				expect(err.message).toContain('not in a group the privilege is given to');
				expect(calls('api_key.delete')).toHaveLength(0);
			});

			it('says the membership looks right when it does, so the person knows to simply wait', async () => {
				server.handlers.set('api_key.create', notYet);
				server.handlers.set('user.query', ([filters]) => (isLookup(filters) ? [{ id: 60, username: 'remora-reader', roles: [], group: { id: 61 }, groups: [50] }] : []));
				server.handlers.set('privilege.query', ([filters]) => (isLookup(filters) ? [{ id: 70, name: 'Remora reads', roles: ['READONLY_ADMIN'], local_groups: [{ id: 50 }] }] : []));
				const err = (await runSetup(request(), actor, 'nas2', async () => {}, new Date(), connect, quick).catch((e) => e as SetupError)) as SetupError;
				expect(err.message).toContain('The membership looks right, so TrueNAS may need a moment: try again in a minute.');
			});

			it('does not retry other errors', async () => {
				server.handlers.set('api_key.create', () => {
					throw new Error('[EINVAL] something else');
				});
				await runSetup(request(), actor, 'nas2', async () => {}, new Date(), connect, quick).catch(() => {});
				expect(calls('api_key.create')).toHaveLength(1);
			});
		});
	});

	describe('on TrueNAS 27, which takes only predefined roles in a privilege', () => {
		beforeEach(() => {
			server.handlers.set('system.info', () => ({ version: '27.0.0', hostname: 'file03' }));
			const inner = server.handlers.get('privilege.create')!;
			server.handlers.set('privilege.create', (params, client) => {
				const d = params[0] as { roles: string[] };
				const bad = d.roles.filter((r) => !['FULL_ADMIN', 'READONLY_ADMIN', 'SHARING_ADMIN', 'REPLICATION_ADMIN'].includes(r));
				if (bad.length) throw new Error('[EINVAL] privilege_create.roles: Using custom privilege sets is deprecated and will be removed in TrueNAS 28. Only the predefined group roles may be granted.');
				return inner(params, client);
			});
		});
		it('previews the predefined roles and what stays read-only', async () => {
			const pv = await previewSetup(request({ writeSets: ['shares', 'nvmeof', 'apps'] }), connect);
			expect(pv.version).toBe('27.0.0');
			expect(pv.plan.predefinedOnly).toBe(true);
			expect(pv.plan.writerRoles).toEqual(['SHARING_ADMIN']);
			expect(pv.plan.warnings.join(' ')).toMatch(/Apps/);
		});
		it('creates the write privilege from Sharing Admin and never sends an individual role or Full Admin', async () => {
			const r = await runSetup(request({ writeSets: ['shares', 'datasets', 'iscsi', 'nvmeof', 'snapshots', 'apps'] }), actor, 'nas2', async () => {}, new Date(), connect);
			const sent = calls('privilege.create').map((c) => (c.params[0] as { name: string; roles: string[] }));
			expect(sent.map((x) => x.name)).toEqual(['Remora reads', 'Remora writes']);
			expect(sent[1]!.roles.sort()).toEqual(['REPLICATION_ADMIN', 'SHARING_ADMIN']);
			expect(sent.flatMap((x) => x.roles)).not.toContain('FULL_ADMIN');
			expect(r.writeKey).toMatch(/key-text/);
		});
		it('creates a Full Admin privilege for the write user when that was chosen, and says so in the preview', async () => {
			const pv = await previewSetup(request({ writeSets: ['apps', 'datasets'], fullAdmin: true }), connect);
			expect(pv.plan.writerRoles).toEqual(['FULL_ADMIN']);
			await runSetup(request({ writeSets: ['apps', 'datasets'], fullAdmin: true }), actor, 'nas2', async () => {}, new Date(), connect);
			const sent = calls('privilege.create').map((c) => c.params[0] as { name: string; roles: string[] });
			expect(sent.find((x) => x.name === 'Remora writes')!.roles).toEqual(['FULL_ADMIN']);
			expect(sent.find((x) => x.name === 'Remora reads')!.roles).toEqual(['READONLY_ADMIN']);
		});
		it('on a server whose write privilege was made on an older release, adds a second one and a new key, and leaves the old one alone', async () => {
			groupsDb.push({ id: 50, gid: 3050, name: 'remora-readers' }, { id: 51, gid: 3051, name: 'remora-writers' });
			existing.groups = [{ id: 50, gid: 3050, name: 'remora-readers', builtin: false }, { id: 51, gid: 3051, name: 'remora-writers', builtin: false }];
			existing.users = [
				{ id: 60, username: 'remora-reader', local: true, builtin: false, group: { id: 60 }, groups: [50] },
				{ id: 61, username: 'remora-writer', local: true, builtin: false, group: { id: 61 }, groups: [51] }
			];
			existing.privileges = [
				{ id: 70, name: 'Remora reads', roles: ['READONLY_ADMIN'], local_groups: [{ id: 50, name: 'remora-readers' }] },
				{ id: 71, name: 'Remora writes', roles: ['SHARING_SMB_WRITE', 'APPS_WRITE'], local_groups: [{ id: 51, name: 'remora-writers' }] }
			];
			const r = await runSetup(request({ writeSets: ['nvmeof', 'apps'], fullAdmin: true }), actor, 'nas2', async () => {}, new Date(), connect);
			const sent = calls('privilege.create').map((c) => c.params[0] as { name: string; roles: string[] });
			expect(sent).toHaveLength(1);
			expect(sent[0]).toMatchObject({ name: 'Remora writes (TrueNAS 27)', roles: ['FULL_ADMIN'] });
			expect(calls('group.create')).toHaveLength(0);
			expect(calls('user.create')).toHaveLength(0);
			expect(r.writeKey).toMatch(/key-text/);
		});
		it('makes only the read-only user when every ticked feature needs Full Admin', async () => {
			const r = await runSetup(request({ writeSets: ['apps', 'accounts'] }), actor, 'nas2', async () => {}, new Date(), connect);
			expect(r.writeKey).toBeNull();
			expect(calls('privilege.create')).toHaveLength(1);
		});
	});

	describe('replacing the keys of a server that is already set up', () => {
		// the state of a server set up earlier by Remora, plus a key somebody made by hand and one of another user
		const setUpEarlier = () => {
			existing = {
				groups: [{ id: 50, gid: 3050, name: 'remora-readers', builtin: false }],
				users: [{ id: 60, username: 'remora-reader', local: true, builtin: false, group: { id: 61 }, groups: [50] }],
				privileges: [{ id: 70, name: 'Remora reads', roles: ['READONLY_ADMIN'], local_groups: [{ id: 50 }] }]
			};
			server.handlers.set('api_key.query', () => [
				{ id: 11, name: 'remora-reader-20261209120000', username: 'remora-reader' },
				{ id: 12, name: 'laptop', username: 'remora-reader' },
				{ id: 13, name: 'remora-reader-20261209120000', username: 'truenas_admin' },
				{ id: 14, name: 'remora-writer-20261209120000', username: 'remora-writer' },
				{ id: 15, name: 'remora-reader-notatimestamp', username: 'remora-reader' }
			]);
		};

		it('knows which keys are Remora-made by name, and only for its two users', () => {
			expect(isRemoraKeyName('remora-reader-20261209120000', 'remora-reader')).toBe(true);
			expect(isRemoraKeyName('remora-writer-20261209120000', 'remora-writer')).toBe(true);
			expect(isRemoraKeyName('remora-writer-20261209120000', 'remora-reader')).toBe(false);
			expect(isRemoraKeyName('remora-reader-2026120912', 'remora-reader')).toBe(false);
			expect(isRemoraKeyName('laptop', 'remora-reader')).toBe(false);
			expect(isRemoraKeyName('remora-reader-20261209120000', 'truenas_admin')).toBe(false);
		});

		it('lists only the keys Remora made earlier in the preview', async () => {
			setUpEarlier();
			const p = await previewSetup(request(), connect);
			expect(p.oldKeys).toEqual([{ user: 'remora-reader', name: 'remora-reader-20261209120000' }, { user: 'remora-writer', name: 'remora-writer-20261209120000' }]);
			expect(calls('api_key.delete')).toHaveLength(0);
		});

		it('makes only new keys on a server that is set up, then deletes the earlier Remora keys and nothing else', async () => {
			setUpEarlier();
			let saved: string | null = null;
			const r = await runSetup({ ...request(), revokeOld: true }, actor, 'nas2', async (made) => void (saved = made.readKey), new Date('2026-12-10T10:00:00Z'), connect);
			expect(created()).toEqual(['api_key.create']);
			expect(saved).toBe(r.readKey);
			// the two of Remora's own are deleted; the hand-made one, the other user's and the odd name stay
			expect(calls('api_key.delete').map((c) => c.params[0])).toEqual([11, 14]);
			expect(r.revoked).toEqual(['API key remora-reader-20261209120000 of remora-reader', 'API key remora-writer-20261209120000 of remora-writer']);
			expect(r.notRevoked).toEqual([]);
			const e = auditEntries().filter((x) => x.method === 'api_key.delete');
			expect(e.map((x) => x.outcome)).toEqual(['requested', 'ok', 'requested', 'ok']);
			expect(e[0]!.target).toBe('API key remora-reader-20261209120000 of remora-reader (replaced by a new one) on nas2.lan (as administrator truenas_admin)');
		});

		it('deletes nothing of the earlier keys unless asked to', async () => {
			setUpEarlier();
			await runSetup(request(), actor, 'nas2', async () => {}, new Date(), connect);
			expect(calls('api_key.delete')).toHaveLength(0);
		});

		it('keeps the earlier keys when the new ones could not be saved (and removes the new ones instead)', async () => {
			setUpEarlier();
			const err = (await runSetup({ ...request(), revokeOld: true }, actor, 'nas2', async () => {
				throw new Error('could not save the servers file');
			}, new Date(), connect).catch((e) => e as SetupError)) as SetupError;
			expect(err.message).toContain('could not save the servers file');
			const deleted = calls('api_key.delete').map((c) => c.params[0]);
			expect(deleted).not.toContain(11);
			expect(deleted).not.toContain(14);
			expect(deleted).toHaveLength(1);
		});

		it('reports an earlier key it could not delete, without undoing the replacement', async () => {
			setUpEarlier();
			server.handlers.set('api_key.delete', () => {
				throw new Error('nope');
			});
			const r = await runSetup({ ...request(), revokeOld: true }, actor, 'nas2', async () => {}, new Date(), connect);
			expect(r.readKey).toMatch(/key-text/);
			expect(r.revoked).toEqual([]);
			expect(r.notRevoked).toHaveLength(2);
		});
	});

	describe('auditSetupFailure', () => {
		it('records an attempt that stopped before anything was created, with the reason and no password', () => {
			auditSetupFailure(actor, 'file02', 'file02.example.test', 'truenas_admin', 'setup', 'The administrator name or password was not accepted.');
			auditSetupFailure(actor, null, 'file02.example.test', 'truenas_admin', 'preview', 'The server\'s certificate is not trusted.');
			const e = auditEntries();
			expect(e.map((x) => `${x.method}:${x.outcome}:${x.server ?? '-'}`)).toEqual(['remora.setup:failed:file02', 'remora.setup:failed:-']);
			expect(e[0]!.target).toBe('server file02 on file02.example.test (as administrator truenas_admin)');
			expect(e[1]!.target).toBe('a new server on file02.example.test (as administrator truenas_admin)');
			expect(e[0]!.error).toContain('not accepted');
		});
	});
});
