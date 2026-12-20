import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { LoginLimited, ReplicateStepFailed } from './replicate.ts';
import { parsePullInput, pullBlocked, runPull, type PullContext, type PullInput } from './replicate-pull.ts';
import { Blocked } from './user-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import { followsSchema, pullSchemaProblem, pullSourceProblem, pullTargetProblem, pullTaskName, schemaPattern, type PullSourceFacts } from '../replicate-pull.ts';

const PASSWORD = 'hunter2-secret';
const admin = { username: 'root', password: PASSWORD };
const SCHEMA = 'auto-%Y-%m-%d_%H-%M';
const input = (over: Partial<PullInput> = {}): PullInput => ({
	source: 'file03',
	sourceDataset: 'minivault/remora-scratch',
	targetDataset: 'tank/pulled',
	recursive: false,
	rhythm: 'daily',
	namingSchema: SCHEMA,
	runNow: true,
	acceptUnverifiedCertificate: true,
	confirm: 'tank/pulled',
	admin,
	encryption: null,
	...over
});
const body = (over: Record<string, unknown> = {}) => ({ ...input(), ...over });
const facts = (over: Partial<PullSourceFacts> = {}): PullSourceFacts => ({ connected: true, exists: true, blocked: null, encrypted: false, sshRunning: true, snapshotNames: ['auto-2026-12-19_00-00'], ...over });

describe('naming schemas', () => {
	it('turns a schema into a pattern for snapshot names', () => {
		expect(schemaPattern(SCHEMA).test('auto-2026-12-19_00-00')).toBe(true);
		expect(followsSchema('auto-2026-12-19_00-00', SCHEMA)).toBe(true);
		expect(followsSchema('auto-2026-12-19_00-00x', SCHEMA)).toBe(false);
		expect(followsSchema('manual', SCHEMA)).toBe(false);
		expect(followsSchema('x.y-2026-12-19_00:00', 'x.y-%Y-%m-%d_%H:%M')).toBe(true);
		// a dot in the schema is a dot, not "any character"
		expect(followsSchema('xay-2026-12-19_00:00', 'x.y-%Y-%m-%d_%H:%M')).toBe(false);
	});
	it('needs a valid schema and at least one snapshot that follows it', () => {
		expect(pullSchemaProblem('weekly', ['weekly'])).toMatch(/must contain/);
		expect(pullSchemaProblem(SCHEMA, null)).toMatch(/could not be read/);
		expect(pullSchemaProblem(SCHEMA, [])).toMatch(/no snapshot/);
		expect(pullSchemaProblem(SCHEMA, ['manual-1'])).toMatch(/named like/);
		expect(pullSchemaProblem(SCHEMA, ['manual-1', 'auto-2026-12-19_00-00'])).toBeNull();
	});
});

describe('the source and the target', () => {
	it('names what is wrong with the source, first problem wins', () => {
		expect(pullSourceProblem(facts({ connected: false }), 'a/b')).toMatch(/not connected/);
		expect(pullSourceProblem(facts({ sshRunning: false }), 'a/b')).toMatch(/SSH service is not running/);
		expect(pullSourceProblem(facts({ exists: false }), 'a/b')).toMatch(/does not exist on that server/);
		expect(pullSourceProblem(facts({ blocked: 'a system dataset' }), 'a/b')).toMatch(/a system dataset/);
		expect(pullSourceProblem(facts({ encrypted: true }), 'a/b')).toMatch(/encrypted/);
		expect(pullSourceProblem(facts({ sshRunning: null }), 'a/b')).toBeNull();
		expect(pullSourceProblem(facts(), 'a/b')).toBeNull();
	});
	it('wants a new local dataset below an existing filesystem', () => {
		expect(pullTargetProblem('tank', null)).toMatch(/below a pool/);
		expect(pullTargetProblem('tank/pulled', { parentUsable: true, targetExists: true })).toMatch(/exists already.*never uses/);
		expect(pullTargetProblem('tank/pulled', { parentUsable: false, targetExists: false })).toMatch(/tank does not exist/);
		expect(pullTargetProblem('tank/pulled', { parentUsable: true, targetExists: false })).toBeNull();
	});
	it('names the task by source server, dataset and target', () => {
		expect(pullTaskName('file03', 'minivault/x', 'tank/y')).toBe('file03:minivault/x to tank/y');
	});
});

describe('parsePullInput', () => {
	it('takes exactly the documented keys', () => {
		expect(parsePullInput(body())).toEqual(input());
		for (const extra of ['allowFromScratch', 'direction', 'sshCredentials', 'retention', 'readonly', 'periodicSnapshotTasks']) {
			expect(() => parsePullInput(body({ [extra]: true })), extra).toThrow(/Not accepted here/);
		}
	});
	it('needs a server, a dataset below a pool, a valid new dataset, a rhythm and a login', () => {
		expect(() => parsePullInput(body({ source: 'Bad Id' }))).toThrow(/Pick the server/);
		expect(() => parsePullInput(body({ sourceDataset: 'minivault' }))).toThrow(/below a pool/);
		expect(() => parsePullInput(body({ sourceDataset: '' }))).toThrow(/Pick the dataset/);
		expect(() => parsePullInput(body({ targetDataset: 'tank' }))).toThrow(/pool itself/);
		expect(() => parsePullInput(body({ rhythm: 'every-second' }))).toThrow(/how often/);
		expect(() => parsePullInput(body({ namingSchema: 3 }))).toThrow(/naming schema/);
		expect(() => parsePullInput(body({ recursive: 'yes' }))).toThrow(/true or false/);
		expect(() => parsePullInput(body({ admin: { username: 'root' } }))).toThrow(/password/);
		expect(parsePullInput(body({ admin: null })).admin).toBeNull();
	});
	it('falls back to the usual schema for an empty one and leaves the certificate tick off when missing', () => {
		expect(parsePullInput(body({ namingSchema: '  ' })).namingSchema).toBe(SCHEMA);
		const { acceptUnverifiedCertificate: _omit, ...rest } = body();
		expect(parsePullInput(rest).acceptUnverifiedCertificate).toBe(false);
	});
});

const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };

describe('against a fake TrueNAS', () => {
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];
	let ctx: PullContext;
	let connections: Array<{ id: number; name: string; host: string | null }> | null;
	let names: string[] | null;
	let sourceFacts: PullSourceFacts;
	let logins: number;
	let presented: string | null;
	const calls = (m: string) => server.calls.filter((c) => c.method === m);

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('keychaincredential.setup_ssh_connection', () => ({ id: 7, name: 'remora-to-file03' }));
		server.handlers.set('replication.create', () => ({ id: 5 }));
		server.handlers.set('replication.run', () => 99);
		conn = new TrueNASConnection({ url: server.url, apiKey: 'write-key', allowInsecureTransport: true, isMethodAllowed: isWriteMethod, allowlistName: 'write', logger: quiet });
		conn.start();
		await conn.waitUntilReady(2000);
		writer = new Writer({ client: conn, authConfigured: true });
		audit = [];
		setAuditSink((l) => audit.push(l));
		connections = [];
		names = [];
		sourceFacts = facts();
		logins = 0;
		presented = 'AA:BB';
		ctx = {
			actor,
			writer,
			local: {
				connections: async () => connections,
				replicationNames: async () => names,
				targetFacts: async () => ({ parentUsable: true, targetExists: false })
			},
			source: {
				id: 'file03',
				hostname: 'file03',
				address: { host: 'file03.ad.doman.dk', fingerprint: 'AA:BB' },
				facts: async () => sourceFacts
			},
			allowLogin: () => {
				logins++;
				return true;
			},
			presentedFingerprint: async () => presented
		};
	});

	afterEach(async () => {
		await conn.stop();
		await server.close();
		setAuditSink((l) => console.log(l));
	});

	it('sets up the connection, then creates a PULL task on its own schedule and runs it once', async () => {
		const r = await runPull(ctx, input());
		expect(r).toMatchObject({ connection: { id: 7, created: true }, replicationId: 5, jobId: 99, warning: null });
		const setup = calls('keychaincredential.setup_ssh_connection');
		expect(setup).toHaveLength(1);
		expect(setup[0]!.params).toEqual([
			{
				private_key: { generate_key: true, name: 'remora-to-file03-key' },
				connection_name: 'remora-to-file03',
				setup_type: 'SEMI-AUTOMATIC',
				semi_automatic_setup: { url: 'https://file03.ad.doman.dk', verify_ssl: false, admin_username: 'root', password: PASSWORD }
			}
		]);
		expect(calls('replication.create')[0]!.params).toEqual([
			{
				name: 'file03:minivault/remora-scratch to tank/pulled',
				direction: 'PULL',
				transport: 'SSH',
				ssh_credentials: 7,
				source_datasets: ['minivault/remora-scratch'],
				target_dataset: 'tank/pulled',
				recursive: false,
				naming_schema: [SCHEMA],
				auto: true,
				schedule: { minute: '0', hour: '0', dom: '*', month: '*', dow: '*', begin: '00:00', end: '23:59' },
				retention_policy: 'SOURCE',
				readonly: 'SET',
				allow_from_scratch: false,
				encryption: false,
				enabled: true
			}
		]);
		expect(calls('replication.run')[0]!.params).toEqual([5]);
		// no snapshot task and no snapshot is made, here or anywhere: a pull only fetches
		expect(server.calls.filter((c) => /snapshot(task)?\./.test(c.method))).toEqual([]);
	});

	it('creates an encrypted local copy with a passphrase, and keeps the passphrase out of the audit log', async () => {
		const enc = { passphrase: 'correct horse battery', acceptNoRecovery: true };
		await runPull(ctx, input({ encryption: enc }));
		const p = (calls('replication.create')[0]!.params as Array<Record<string, unknown>>)[0]!;
		expect(p).toMatchObject({ direction: 'PULL', encryption: true, encryption_inherit: false, encryption_key_format: 'PASSPHRASE', encryption_key: enc.passphrase, encryption_key_location: '$TrueNAS', allow_from_scratch: false });
		expect(audit.join('\n')).toContain('(encrypted with a passphrase)');
		expect(audit.join('\n')).not.toContain(enc.passphrase);
	});
	it('sends only the off switch when no encryption is chosen', async () => {
		await runPull(ctx, input());
		const p = (calls('replication.create')[0]!.params as Array<Record<string, unknown>>)[0]!;
		expect(p.encryption).toBe(false);
		expect('encryption_key' in p).toBe(false);
	});
	it('refuses a weak passphrase, a missing tick and an encrypted parent before any call', async () => {
		expect(await pullBlocked(ctx, input({ encryption: { passphrase: 'short', acceptNoRecovery: true } }))).toMatch(/at least/);
		expect(await pullBlocked(ctx, input({ encryption: { passphrase: 'correct horse battery', acceptNoRecovery: false } }))).toMatch(/Tick the box/);
		ctx.local.targetFacts = async () => ({ parentUsable: true, targetExists: false, parentEncrypted: true });
		expect(await pullBlocked(ctx, input({ encryption: { passphrase: 'correct horse battery', acceptNoRecovery: true } }))).toMatch(/encrypted already/);
		expect(calls('replication.create')).toHaveLength(0);
	});
	it('never lets the administrator password reach the audit log, and audits every step', async () => {
		await runPull(ctx, input());
		expect(audit.join('\n')).not.toContain(PASSWORD);
		const targets = audit.map((l) => JSON.parse(l.slice(8)).target);
		expect(targets).toContain('set up SSH connection remora-to-file03 to file03 (file03) (as administrator root)');
		expect(targets).toContain('create replication task file03:minivault/remora-scratch to tank/pulled (pull from file03 (file03))');
		expect(targets).toContain('run replication task file03:minivault/remora-scratch to tank/pulled');
	});

	it('scrubs the password from a failure of the SSH setup and creates nothing', async () => {
		server.handlers.set('keychaincredential.setup_ssh_connection', () => {
			throw new Error(`[EINVAL] login failed for root with password ${PASSWORD}`);
		});
		const err = await runPull(ctx, input()).catch((e: Error) => e);
		expect((err as Error).message).not.toContain(PASSWORD);
		expect(audit.join('\n')).not.toContain(PASSWORD);
		expect(calls('replication.create')).toHaveLength(0);
	});

	it('reuses the connection a push made (same name), sending no login', async () => {
		connections = [{ id: 3, name: 'remora-to-file03', host: 'file03.ad.doman.dk' }];
		const r = await runPull(ctx, input());
		expect(r.connection).toEqual({ id: 3, created: false });
		expect(logins).toBe(0);
		expect(calls('keychaincredential.setup_ssh_connection')).toHaveLength(0);
		expect((calls('replication.create')[0]!.params as Array<{ ssh_credentials: number }>)[0]!.ssh_credentials).toBe(3);
	});

	it('refuses a connection of that name that goes somewhere else, and checks the certificate before sending the login', async () => {
		connections = [{ id: 3, name: 'remora-to-file03', host: 'elsewhere' }];
		await expect(runPull(ctx, input())).rejects.toThrow(/goes to elsewhere/);
		connections = [];
		presented = 'CC:DD';
		await expect(runPull(ctx, input())).rejects.toThrow(/different certificate/);
		expect(calls('keychaincredential.setup_ssh_connection')).toHaveLength(0);
	});

	it('refuses when the login limit is reached, before sending it', async () => {
		ctx.allowLogin = () => false;
		await expect(runPull(ctx, input())).rejects.toBeInstanceOf(LoginLimited);
		expect(calls('keychaincredential.setup_ssh_connection')).toHaveLength(0);
	});

	it('stops before any call for every blocked case', async () => {
		const cases: Array<[() => void, Partial<PullInput>, RegExp]> = [
			[() => {}, { confirm: 'tank/other' }, /Type the new dataset/],
			[() => (sourceFacts = facts({ exists: false })), {}, /does not exist on that server/],
			[() => (sourceFacts = facts({ encrypted: true })), {}, /encrypted/],
			[() => (sourceFacts = facts({ sshRunning: false })), {}, /SSH service/],
			[() => (sourceFacts = facts({ snapshotNames: ['manual'] })), {}, /named like/],
			[() => (sourceFacts = facts({ snapshotNames: null })), {}, /could not be read/],
			[() => (ctx.local.targetFacts = async () => ({ parentUsable: true, targetExists: true })), {}, /exists already/],
			[() => (names = null), {}, /could not be read/],
			[() => (names = ['FILE03:minivault/remora-scratch to tank/pulled']), {}, /already exists on this server/],
			[() => {}, { acceptUnverifiedCertificate: false }, /Tick the box/]
		];
		for (const [setup, over, re] of cases) {
			setup();
			await expect(pullBlocked(ctx, input(over)), String(re)).resolves.toMatch(re);
			await expect(runPull(ctx, input(over))).rejects.toBeInstanceOf(Blocked);
			// reset what the case changed
			sourceFacts = facts();
			names = [];
			ctx.local.targetFacts = async () => ({ parentUsable: true, targetExists: false });
		}
		expect(server.calls.filter((c) => c.method.startsWith('replication.') || c.method.startsWith('keychain'))).toEqual([]);
		expect(await pullBlocked(ctx, input())).toBeNull();
	});

	it('says what exists when the task cannot be created, and deletes nothing', async () => {
		server.handlers.set('replication.create', () => {
			throw new Error('[EINVAL] nope');
		});
		const err = await runPull(ctx, input()).catch((e: Error) => e);
		expect(err).toBeInstanceOf(ReplicateStepFailed);
		expect((err as Error).message).toMatch(/was just made.*could not be created: .*nope.*reuses the connection/);
		expect(server.calls.filter((c) => /delete|update/.test(c.method))).toEqual([]);
	});

	it('keeps a good task when only the first run fails, and does not run when run-now is off', async () => {
		server.handlers.set('replication.run', () => {
			throw new Error('busy');
		});
		const r = await runPull(ctx, input());
		expect(r.replicationId).toBe(5);
		expect(r.jobId).toBeNull();
		expect(r.warning).toMatch(/first run could not be started: .*busy/);
		const again = await runPull({ ...ctx, local: { ...ctx.local, connections: async () => [{ id: 7, name: 'remora-to-file03', host: 'file03.ad.doman.dk' }] } }, input({ runNow: false, targetDataset: 'tank/p2', confirm: 'tank/p2' }));
		expect(again).toMatchObject({ jobId: null, warning: null });
		expect(calls('replication.run')).toHaveLength(1);
	});
});

describe('allowlist', () => {
	it('creates and runs through the existing methods only: no restore of other kinds, no run once, no config', () => {
		for (const m of ['replication.create', 'replication.run', 'keychaincredential.setup_ssh_connection']) {
			expect(isWriteMethod(m), m).toBe(true);
			expect(isReadMethod(m), m).toBe(false);
		}
		for (const m of ['replication.run_onetime', 'replication.config.update', 'keychaincredential.create', 'keychaincredential.delete']) expect(isWriteMethod(m), m).toBe(false);
	});
});
