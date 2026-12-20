import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { findSnapshotTask, LoginLimited, parseReplicateInput, replicateBlocked, ReplicateStepFailed, rhythmSchedule, runReplicate, type ReplicateContext, type ReplicateInput } from './replicate.ts';
import { Blocked } from './user-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import type { SnapshotTask } from '../live.ts';

const PASSWORD = 'hunter2-secret';
const admin = { username: 'root', password: PASSWORD };
const input = (over: Partial<ReplicateInput> = {}): ReplicateInput => ({
	target: 'file02',
	sourceDataset: 'minivault/remora-scratch',
	targetDataset: 'tank/rk-scratch',
	recursive: false,
	rhythm: 'daily',
	runNow: true,
	acceptUnverifiedCertificate: true,
	confirm: 'tank/rk-scratch',
	admin,
	encryption: null,
	...over
});
const body = (over: Record<string, unknown> = {}) => ({ ...input(), ...over });

describe('parseReplicateInput', () => {
	it('takes an optional encryption object with a passphrase and the tick, nothing else', () => {
		expect(parseReplicateInput(body({ encryption: { passphrase: 'correct horse battery', acceptNoRecovery: true } })).encryption).toEqual({ passphrase: 'correct horse battery', acceptNoRecovery: true });
		expect(parseReplicateInput(body({ encryption: { passphrase: 'correct horse battery' } })).encryption).toEqual({ passphrase: 'correct horse battery', acceptNoRecovery: false });
		expect(parseReplicateInput(body({ encryption: null })).encryption).toBeNull();
		expect(() => parseReplicateInput(body({ encryption: { passphrase: 'correct horse battery', keyFile: '/x' } }))).toThrow(/Not accepted here: keyFile/);
		expect(() => parseReplicateInput(body({ encryption: { passphrase: 'correct horse battery', key: 'ab12', format: 'HEX' } }))).toThrow(/Not accepted here/);
		expect(() => parseReplicateInput(body({ encryption: { acceptNoRecovery: true } }))).toThrow(/passphrase/);
		expect(() => parseReplicateInput(body({ encryption: 'secret' }))).toThrow();
	});
	it('takes exactly the documented keys', () => {
		expect(parseReplicateInput(body())).toEqual(input());
		expect(() => parseReplicateInput(body({ allowFromScratch: true }))).toThrow(/Not accepted here: allowFromScratch/);
		expect(() => parseReplicateInput(body({ direction: 'PULL' }))).toThrow(/Not accepted here: direction/);
	});
	it('needs a dataset below a pool, a valid target, a rhythm and an administrator login', () => {
		expect(() => parseReplicateInput(body({ sourceDataset: 'minivault' }))).toThrow(/below a pool/);
		expect(() => parseReplicateInput(body({ sourceDataset: '' }))).toThrow(/Pick the dataset/);
		expect(() => parseReplicateInput(body({ targetDataset: 'tank' }))).toThrow(/pool itself/);
		expect(() => parseReplicateInput(body({ target: 'Bad Id' }))).toThrow(/Pick the server/);
		expect(() => parseReplicateInput(body({ rhythm: 'every-second' }))).toThrow(/how often/);
		expect(() => parseReplicateInput(body({ recursive: 'yes' }))).toThrow(/true or false/);
		expect(() => parseReplicateInput(body({ admin: { username: 'root' } }))).toThrow(/password/);
		expect(() => parseReplicateInput(body({ admin: { ...admin, extra: 1 } }))).toThrow(/Not accepted here: extra/);
	});
	it('the administrator login may be left out (null) but, when given, is parsed strictly', () => {
		const { admin: _omit, ...rest } = body();
		expect(parseReplicateInput(rest).admin).toBeNull();
		expect(parseReplicateInput(body({ admin: null })).admin).toBeNull();
		expect(parseReplicateInput(body()).admin).toEqual(admin);
	});
	it('does not treat the certificate tick as set when it is missing', () => {
		const { acceptUnverifiedCertificate: _omit, ...rest } = body();
		expect(parseReplicateInput(rest).acceptUnverifiedCertificate).toBe(false);
	});
});

describe('rhythmSchedule and findSnapshotTask', () => {
	it('words each rhythm as a whole-day schedule', () => {
		expect(rhythmSchedule('hourly')).toMatchObject({ minute: '0', hour: '*', dom: '*', dow: '*' });
		expect(rhythmSchedule('daily')).toMatchObject({ minute: '0', hour: '0', dow: '*' });
		expect(rhythmSchedule('weekly')).toMatchObject({ minute: '0', hour: '0', dow: '7' });
	});
	it('reuses only an enabled task for the same dataset and recursion with a naming schema', () => {
		const t = (over: Partial<SnapshotTask>) => ({ id: 1, dataset: 'a/b', enabled: true, recursive: false, naming_schema: 'auto-%Y', ...over }) as SnapshotTask;
		expect(findSnapshotTask([t({})], 'a/b', false)?.id).toBe(1);
		expect(findSnapshotTask([t({ enabled: false })], 'a/b', false)).toBeNull();
		expect(findSnapshotTask([t({ recursive: true })], 'a/b', false)).toBeNull();
		expect(findSnapshotTask([t({ dataset: 'a/c' })], 'a/b', false)).toBeNull();
	});
});

const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };

describe('against a fake TrueNAS', () => {
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];
	let ctx: ReplicateContext;
	let tasks: SnapshotTask[];
	let connections: Array<{ id: number; name: string; host: string | null }> | null;
	let names: string[] | null;
	let logins: number;
	let presented: string | null;
	const calls = (m: string) => server.calls.filter((c) => c.method === m);

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('keychaincredential.setup_ssh_connection', () => ({ id: 7, name: 'remora-to-file02' }));
		server.handlers.set('pool.snapshottask.create', () => ({ id: 11 }));
		server.handlers.set('replication.create', () => ({ id: 5 }));
		server.handlers.set('pool.snapshot.create', () => ({}));
		server.handlers.set('replication.run', () => 99);
		conn = new TrueNASConnection({ url: server.url, apiKey: 'write-key', allowInsecureTransport: true, isMethodAllowed: isWriteMethod, allowlistName: 'write', logger: quiet });
		conn.start();
		await conn.waitUntilReady(2000);
		writer = new Writer({ client: conn, authConfigured: true });
		audit = [];
		setAuditSink((l) => audit.push(l));
		tasks = [];
		connections = [];
		names = [];
		logins = 0;
		presented = 'AA:BB';
		ctx = {
			actor,
			writer,
			source: {
				dataset: async () => ({ exists: true, blocked: null, encrypted: false }),
				snapshotTasks: () => tasks,
				refreshSnapshotTasks: async () => {},
				connections: async () => connections,
				replicationNames: async () => names
			},
			target: {
				id: 'file02',
				hostname: 'file02',
				address: { host: 'file02.ad.doman.dk', fingerprint: 'AA:BB' },
				facts: async () => ({ connected: true, parentUsable: true, targetExists: false, sshRunning: true })
			},
			allowLogin: () => {
				logins++;
				return true;
			},
			presentedFingerprint: async () => presented,
			now: () => Date.UTC(2026, 11, 16, 15, 7)
		};
	});

	afterEach(async () => {
		await conn.stop();
		await server.close();
		setAuditSink((l) => console.log(l));
	});

	it('sets up the connection, the snapshot task and the replication, then takes a snapshot and runs it', async () => {
		const r = await runReplicate(ctx, input());
		expect(r).toEqual({ connection: { id: 7, created: true }, snapshotTask: { id: 11, created: true }, replicationId: 5, jobId: 99, warning: null });
		expect(server.calls.map((c) => c.method).filter((m) => !m.startsWith('auth.') && m !== 'core.ping')).toEqual(['keychaincredential.setup_ssh_connection', 'pool.snapshottask.create', 'replication.create', 'pool.snapshot.create', 'replication.run']);
		expect(logins).toBe(1);
		expect(calls('keychaincredential.setup_ssh_connection')[0]!.params).toEqual([
			{
				private_key: { generate_key: true, name: 'remora-to-file02-key' },
				connection_name: 'remora-to-file02',
				setup_type: 'SEMI-AUTOMATIC',
				semi_automatic_setup: { url: 'https://file02.ad.doman.dk', verify_ssl: false, admin_username: 'root', password: PASSWORD }
			}
		]);
		expect(calls('pool.snapshottask.create')[0]!.params).toEqual([
			expect.objectContaining({ dataset: 'minivault/remora-scratch', naming_schema: 'auto-%Y-%m-%d_%H-%M', lifetime_value: 2, lifetime_unit: 'WEEK', recursive: false, allow_empty: true, enabled: true })
		]);
		expect(calls('replication.create')[0]!.params).toEqual([
			{
				name: 'minivault/remora-scratch to file02:tank/rk-scratch',
				direction: 'PUSH',
				transport: 'SSH',
				ssh_credentials: 7,
				source_datasets: ['minivault/remora-scratch'],
				target_dataset: 'tank/rk-scratch',
				recursive: false,
				periodic_snapshot_tasks: [11],
				auto: true,
				schedule: null,
				retention_policy: 'SOURCE',
				readonly: 'SET',
				allow_from_scratch: false,
				encryption: false,
				enabled: true
			}
		]);
		expect(calls('pool.snapshot.create')[0]!.params).toEqual([{ dataset: 'minivault/remora-scratch', name: 'auto-2026-12-16_15-07', recursive: false }]);
		expect(calls('replication.run')[0]!.params).toEqual([5]);
	});

	it('creates an encrypted copy with a passphrase: the key fields, never inherited, never a file, and the passphrase in no audit line', async () => {
		const enc = { passphrase: 'correct horse battery', acceptNoRecovery: true };
		await runReplicate(ctx, input({ encryption: enc }));
		const p = (calls('replication.create')[0]!.params as Array<Record<string, unknown>>)[0]!;
		expect(p).toMatchObject({ encryption: true, encryption_inherit: false, encryption_key_format: 'PASSPHRASE', encryption_key: enc.passphrase, encryption_key_location: '$TrueNAS', allow_from_scratch: false, readonly: 'SET' });
		const created = audit.map((l) => l.replace(/^\[audit\] /, '')).filter((l) => l.includes('create replication task'));
		expect(created).toHaveLength(2);
		expect(created.join('\n')).toContain('(encrypted with a passphrase)');
		expect(audit.join('\n')).not.toContain(enc.passphrase);
	});
	it('does not send a word of encryption but the off switch when none is chosen', async () => {
		await runReplicate(ctx, input());
		const p = (calls('replication.create')[0]!.params as Array<Record<string, unknown>>)[0]!;
		expect(p.encryption).toBe(false);
		for (const k of ['encryption_inherit', 'encryption_key', 'encryption_key_format', 'encryption_key_location']) expect(k in p).toBe(false);
	});
	it('scrubs the passphrase from a TrueNAS error, audits the failure and says what exists', async () => {
		server.handlers.set('replication.create', () => {
			throw new Error('bad key correct horse battery for the dataset');
		});
		const err = await runReplicate(ctx, input({ encryption: { passphrase: 'correct horse battery', acceptNoRecovery: true } })).catch((e: Error) => e);
		expect(err).toBeInstanceOf(ReplicateStepFailed);
		expect(String((err as Error).message)).not.toContain('correct horse battery');
		expect(audit.join('\n')).not.toContain('correct horse battery');
	});
	it('refuses a short passphrase, a missing no-recovery tick and an encrypted parent before any call', async () => {
		expect(await replicateBlocked(ctx, input({ encryption: { passphrase: 'short', acceptNoRecovery: true } }))).toMatch(/at least/);
		expect(await replicateBlocked(ctx, input({ encryption: { passphrase: 'correct horse battery', acceptNoRecovery: false } }))).toMatch(/Tick the box/);
		ctx.target.facts = async () => ({ connected: true, parentUsable: true, targetExists: false, sshRunning: true, parentEncrypted: true });
		expect(await replicateBlocked(ctx, input({ encryption: { passphrase: 'correct horse battery', acceptNoRecovery: true } }))).toMatch(/encrypted already/);
		expect(await replicateBlocked(ctx, input())).toBeNull();
		expect(server.calls.filter((c) => c.method === 'replication.create')).toHaveLength(0);
	});

	it('never lets the administrator password reach the audit log, and audits every step', async () => {
		await runReplicate(ctx, input());
		expect(audit.join('\n')).not.toContain(PASSWORD);
		const targets = audit.map((l) => JSON.parse(l.slice(8)).target);
		expect(targets).toContain('set up SSH connection remora-to-file02 to file02 (file02) (as administrator root)');
		expect(targets).toContain('create replication task minivault/remora-scratch to file02 (file02):tank/rk-scratch');
		expect(audit.filter((l) => JSON.parse(l.slice(8)).outcome === 'requested')).toHaveLength(5);
	});

	it('scrubs the password from a failure of the SSH setup', async () => {
		server.handlers.set('keychaincredential.setup_ssh_connection', () => {
			throw new Error(`[EINVAL] login failed for root with password ${PASSWORD}`);
		});
		const err = await runReplicate(ctx, input()).catch((e: Error) => e);
		expect((err as Error).message).not.toContain(PASSWORD);
		expect(audit.join('\n')).not.toContain(PASSWORD);
		expect(calls('replication.create')).toHaveLength(0);
	});

	it('checks the certificate by SHA-256 before sending the login, and uses verify_ssl when nothing is pinned', async () => {
		presented = 'CC:DD';
		await expect(runReplicate(ctx, input())).rejects.toThrow(/different certificate/);
		expect(calls('keychaincredential.setup_ssh_connection')).toHaveLength(0);
		presented = 'aa-bb';
		ctx.target.address.fingerprint = '';
		await runReplicate(ctx, input({ acceptUnverifiedCertificate: false }));
		expect((calls('keychaincredential.setup_ssh_connection')[0]!.params as Array<{ semi_automatic_setup: { verify_ssl: boolean } }>)[0]!.semi_automatic_setup.verify_ssl).toBe(true);
	});

	it('reuses an existing connection and snapshot task without sending a login', async () => {
		connections = [{ id: 3, name: 'remora-to-file02', host: 'file02.ad.doman.dk' }];
		tasks = [{ id: 21, dataset: 'minivault/remora-scratch', enabled: true, recursive: false, naming_schema: 'snap-%Y' } as SnapshotTask];
		const r = await runReplicate(ctx, input());
		expect(r).toMatchObject({ connection: { id: 3, created: false }, snapshotTask: { id: 21, created: false }, replicationId: 5 });
		expect(logins).toBe(0);
		expect(calls('keychaincredential.setup_ssh_connection')).toHaveLength(0);
		expect(calls('pool.snapshottask.create')).toHaveLength(0);
		expect((calls('replication.create')[0]!.params as Array<{ ssh_credentials: number; periodic_snapshot_tasks: number[] }>)[0]).toMatchObject({ ssh_credentials: 3, periodic_snapshot_tasks: [21] });
		// a reused task's own naming schema is not guessed at: no snapshot of ours, but the run goes ahead
		expect(calls('pool.snapshot.create')).toHaveLength(0);
		expect(calls('replication.run')).toHaveLength(1);
	});

	it('reuses an existing connection with no login at all', async () => {
		connections = [{ id: 3, name: 'remora-to-file02', host: 'file02.ad.doman.dk' }];
		const r = await runReplicate(ctx, { ...input(), admin: null });
		expect(r).toMatchObject({ connection: { id: 3, created: false } });
		expect(logins).toBe(0);
		expect(calls('keychaincredential.setup_ssh_connection')).toHaveLength(0);
	});

	it('asks for the login, before sending anything, when the connection has to be made', async () => {
		connections = [];
		await expect(runReplicate(ctx, { ...input(), admin: null })).rejects.toThrow(/needs an administrator's user name and password/);
		expect(logins).toBe(0);
		expect(server.calls.filter((c) => c.method.startsWith('keychain') || c.method.startsWith('replication.') || c.method.startsWith('pool.'))).toHaveLength(0);
	});

	it('refuses a connection of that name that goes somewhere else', async () => {
		connections = [{ id: 3, name: 'remora-to-file02', host: 'other.lan' }];
		await expect(runReplicate(ctx, input())).rejects.toThrow(/goes to other\.lan/);
		expect(server.calls.filter((c) => c.method.startsWith('replication.') || c.method.startsWith('pool.'))).toHaveLength(0);
	});

	it('stops before any call for every blocked case', async () => {
		const cases: Array<[string, () => void, RegExp]> = [
			['unconfirmed', () => {}, /Type the target dataset/],
			['source encrypted', () => (ctx.source.dataset = async () => ({ exists: true, blocked: null, encrypted: true })), /encrypted/],
			['target exists', () => (ctx.target.facts = async () => ({ connected: true, parentUsable: true, targetExists: true, sshRunning: true })), /already exists/],
			['no ssh on target', () => (ctx.target.facts = async () => ({ connected: true, parentUsable: true, targetExists: false, sshRunning: false })), /SSH service/],
			['task exists', () => (names = ['minivault/remora-scratch to file02:tank/rk-scratch']), /already exists on this server/],
			['tasks unreadable', () => (names = null), /could not be read/]
		];
		for (const [label, arrange, message] of cases) {
			arrange();
			const i = label === 'unconfirmed' ? input({ confirm: 'nope' }) : input();
			await expect(runReplicate(ctx, i), label).rejects.toThrow(message);
			expect(await replicateBlocked(ctx, i)).toMatch(message);
			ctx.source.dataset = async () => ({ exists: true, blocked: null, encrypted: false });
			ctx.target.facts = async () => ({ connected: true, parentUsable: true, targetExists: false, sshRunning: true });
			names = [];
		}
		expect(server.calls.filter((c) => c.method.startsWith('replication.') || c.method.startsWith('keychain') || c.method.startsWith('pool.'))).toHaveLength(0);
	});

	it('needs the pinned-certificate tick when the target uses a pinned certificate', async () => {
		await expect(runReplicate(ctx, input({ acceptUnverifiedCertificate: false }))).rejects.toThrow(/Tick the box/);
		expect(logins).toBe(0);
	});

	it('refuses when the administrator login limit is reached, before sending it', async () => {
		ctx.allowLogin = () => false;
		await expect(runReplicate(ctx, input())).rejects.toBeInstanceOf(LoginLimited);
		expect(calls('keychaincredential.setup_ssh_connection')).toHaveLength(0);
	});

	it('says what exists when a later step fails, and never deletes anything', async () => {
		server.handlers.set('replication.create', () => {
			throw new Error('[EINVAL] replication_create.target_dataset: cannot reach');
		});
		const err = (await runReplicate(ctx, input()).catch((e: Error) => e)) as Error;
		expect(err).toBeInstanceOf(ReplicateStepFailed);
		expect(err.message).toMatch(/remora-to-file02 and snapshot task 11 exist/);
		expect(err.message).toMatch(/Trying again reuses both/);
		expect(server.calls.some((c) => /delete/.test(c.method))).toBe(false);
	});

	it('keeps a good task when only the first run fails, and says so', async () => {
		server.handlers.set('replication.run', () => {
			throw new Error('[EFAULT] busy');
		});
		const r = await runReplicate(ctx, input());
		expect(r.replicationId).toBe(5);
		expect(r.jobId).toBeNull();
		expect(r.warning).toMatch(/first run could not be started/);
	});

	it('does not take a snapshot or run when run-now is off', async () => {
		const r = await runReplicate(ctx, input({ runNow: false }));
		expect(r).toMatchObject({ replicationId: 5, jobId: null, warning: null });
		expect(calls('pool.snapshot.create')).toHaveLength(0);
		expect(calls('replication.run')).toHaveLength(0);
	});
});

describe('allowlist', () => {
	it('lists exactly the three writes and the one read, and no way to run once (changing, deleting and restoring are in replication-edit.test.ts and replication-restore.test.ts)', () => {
		for (const m of ['keychaincredential.setup_ssh_connection', 'replication.create', 'replication.run']) {
			expect(isWriteMethod(m)).toBe(true);
			expect(isReadMethod(m)).toBe(false);
		}
		expect(isReadMethod('keychaincredential.query')).toBe(true);
		for (const m of ['replication.run_onetime', 'replication.config.update', 'keychaincredential.create', 'keychaincredential.update', 'keychaincredential.delete', 'keychaincredential.generate_ssh_key_pair', 'keychaincredential.remote_ssh_semiautomatic_setup']) {
			expect(isWriteMethod(m), m).toBe(false);
			expect(isReadMethod(m), m).toBe(false);
		}
	});
});

describe('Blocked', () => {
	it('is what a rule failure throws', async () => {
		expect(new Blocked('x')).toBeInstanceOf(Error);
	});
});
