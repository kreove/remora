import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import {
	parseRsyncCreateInput,
	parseRsyncDeleteInput,
	parseRsyncEditInput,
	rsyncCreateBlocked,
	rsyncDeleteBlocked,
	rsyncEditBlocked,
	runRsyncCreate,
	runRsyncDelete,
	runRsyncEdit
} from './rsync-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import { DEFAULT_FLAGS, rsyncCreateStaticProblem, rsyncHostProblem, rsyncLocalPathProblem, rsyncRemotePathProblem, type RsyncCreateFacts, type RsyncCreateInput } from '../rsync-tasks.ts';
import type { SyncTask } from '../sync-tasks.ts';

const SCHEDULE = { minute: '0', hour: '3', dom: '*', month: '*', dow: '*', begin: '00:00', end: '23:59' };
const input = (over: Partial<RsyncCreateInput> = {}): RsyncCreateInput => ({
	path: '/mnt/tank/scratch/src',
	user: 'nfs_user',
	remoteHost: 'file02.lan',
	remotePort: 22,
	connectionId: 7,
	remotePath: '/mnt/tank/backup',
	direction: 'PUSH',
	desc: 'scratch to file02',
	schedule: SCHEDULE,
	flags: { ...DEFAULT_FLAGS },
	enabled: false,
	acceptDeletes: false,
	...over
});
const facts = (over: Partial<RsyncCreateFacts> = {}): RsyncCreateFacts => ({
	pools: ['tank'],
	path: { exists: true, isDirectory: true, dataset: 'tank/scratch' },
	datasetLocked: false,
	users: ['nfs_user', 'kim'],
	connections: [{ id: 7, name: 'remora-to-file02' }],
	...over
});
const job = (state: string) => ({ state, percent: null, description: null, startedAt: null, finishedAt: null, error: null });
const task = (over: Partial<SyncTask> = {}): SyncTask => ({
	kind: 'rsync',
	id: 5,
	name: 'scratch to file02',
	enabled: true,
	path: '/mnt/tank/scratch/src',
	direction: 'PUSH',
	remote: 'file02.lan:/mnt/tank/backup',
	schedule: 'daily at 03:00',
	mode: 'over SSH, as nfs_user',
	options: [],
	locked: false,
	job: null,
	removesFiles: false,
	rsync: { desc: 'scratch to file02', user: 'nfs_user', mode: 'SSH', flags: { ...DEFAULT_FLAGS }, cron: { ...SCHEDULE } },
	...over
});

describe('the rules for a folder, a host and a remote path', () => {
	it('keeps the folder inside a pool and away from system folders', () => {
		const pools = ['tank'];
		expect(rsyncLocalPathProblem('/mnt/tank/scratch', pools)).toBeNull();
		expect(rsyncLocalPathProblem('/mnt/tank/scratch/', pools)).toBeNull();
		expect(rsyncLocalPathProblem('/etc', pools)).toMatch(/under \/mnt/);
		expect(rsyncLocalPathProblem('/mnt/tank', pools)).toMatch(/whole pool/);
		expect(rsyncLocalPathProblem('/mnt/other/x', pools)).toMatch(/not one of this server's pools/);
		expect(rsyncLocalPathProblem('/mnt/tank/../x', pools)).toMatch(/plain path/);
		expect(rsyncLocalPathProblem('/mnt/tank/.system/x', pools)).toMatch(/system folder/);
		expect(rsyncLocalPathProblem('/mnt/tank/ix-apps/x', pools)).toMatch(/system folder/);
		expect(rsyncLocalPathProblem('/mnt/tank/a\nb', pools)).toMatch(/not allowed/);
	});
	it('refuses a host that could be taken for an ssh option, and accepts names, addresses and user@host', () => {
		for (const ok of ['file02', 'file02.ad.doman.dk', '10.2.102.92', 'backup@file02.lan', 'fe80::1']) expect(rsyncHostProblem(ok), ok).toBeNull();
		for (const bad of ['', '-oProxyCommand=x', 'a b', 'host;rm', '@host', 'a@b@c', '-x@host', 'host/', 'ho$st']) expect(rsyncHostProblem(bad), bad).not.toBeNull();
	});
	it('wants a full remote path that is not the whole file system', () => {
		expect(rsyncRemotePathProblem('/mnt/tank/backup')).toBeNull();
		for (const bad of ['', 'backup', '/', '//', '/a/../b', '/a\u0000b']) expect(rsyncRemotePathProblem(bad), bad).not.toBeNull();
	});
});

describe('parseRsyncCreateInput', () => {
	const body = { path: '/mnt/tank/a', user: 'kim', remoteHost: 'h', remotePort: 22, connectionId: 1, remotePath: '/x', direction: 'PUSH', schedule: { minute: '0', hour: '3', dom: '*', month: '*', dow: '*' }, flags: DEFAULT_FLAGS, enabled: false };
	it('takes the named keys and fills the window of the schedule', () => {
		const i = parseRsyncCreateInput(body);
		expect(i.schedule).toMatchObject({ begin: '00:00', end: '23:59' });
		expect(i.desc).toBe('');
		expect(i.acceptDeletes).toBe(false);
	});
	it('refuses every other key, a missing option, and a mode or free arguments', () => {
		expect(() => parseRsyncCreateInput({ ...body, extra: ['--remove-source-files'] })).toThrow(/Not accepted here: extra/);
		expect(() => parseRsyncCreateInput({ ...body, mode: 'MODULE' })).toThrow(/Not accepted here: mode/);
		expect(() => parseRsyncCreateInput({ ...body, ssh_keyscan: true })).toThrow(/Not accepted here/);
		expect(() => parseRsyncCreateInput({ ...body, flags: { ...DEFAULT_FLAGS, quiet: true } })).toThrow(/Not accepted here: quiet/);
		const { archive: _a, ...partial } = DEFAULT_FLAGS;
		expect(() => parseRsyncCreateInput({ ...body, flags: partial })).toThrow(/archive/);
		expect(() => parseRsyncCreateInput({ ...body, direction: 'BOTH' })).toThrow(/PUSH/);
	});
});

describe('parseRsyncEditInput', () => {
	it('takes the id and any of the description, schedule, flags and tick', () => {
		expect(parseRsyncEditInput({ id: 3, desc: 'x', flags: { delete: true }, acceptDeletes: true })).toEqual({ id: 3, desc: 'x', flags: { delete: true }, acceptDeletes: true });
	});
	it('refuses a change of the folder, the account, the other end, the connection, the direction or free arguments', () => {
		for (const k of ['path', 'user', 'remotehost', 'remoteHost', 'remotepath', 'ssh_credentials', 'direction', 'mode', 'extra', 'enabled']) expect(() => parseRsyncEditInput({ id: 3, [k]: 'x' }), k).toThrow(/Not accepted here/);
		expect(() => parseRsyncEditInput({ id: 3, flags: { quiet: true } })).toThrow(/Not accepted here: quiet/);
		expect(() => parseRsyncEditInput({ id: -1 })).toThrow(/Pick an rsync task/);
	});
});

describe('parseRsyncDeleteInput', () => {
	it('takes the id and the typed name only', () => {
		expect(parseRsyncDeleteInput({ id: 2, confirm: 'x' })).toEqual({ id: 2, confirm: 'x' });
		expect(() => parseRsyncDeleteInput({ id: 2, confirm: 'x', force: true })).toThrow(/Not accepted here: force/);
	});
});

describe('rsyncCreateBlocked', () => {
	it('lets a good task through', () => {
		expect(rsyncCreateBlocked(input(), facts())).toBeNull();
	});
	it('stops on each fact that does not fit', () => {
		expect(rsyncCreateBlocked(input(), facts({ path: null }))).toMatch(/could not look/);
		expect(rsyncCreateBlocked(input(), facts({ path: { exists: false, isDirectory: false, dataset: null } }))).toMatch(/does not exist/);
		expect(rsyncCreateBlocked(input(), facts({ path: { exists: true, isDirectory: false, dataset: 'tank/scratch' } }))).toMatch(/file, not a folder/);
		expect(rsyncCreateBlocked(input(), facts({ datasetLocked: true }))).toMatch(/locked/);
		expect(rsyncCreateBlocked(input(), facts({ datasetLocked: null }))).toMatch(/could not tell/);
		expect(rsyncCreateBlocked(input({ user: 'root' }), facts())).toMatch(/not an account/);
		expect(rsyncCreateBlocked(input(), facts({ users: null }))).toMatch(/could not be read/);
		expect(rsyncCreateBlocked(input({ connectionId: 99 }), facts())).toMatch(/does not exist/);
		expect(rsyncCreateBlocked(input(), facts({ connections: null }))).toMatch(/could not be read/);
	});
	it('needs the tick for a task that deletes, and a valid schedule', () => {
		const d = { ...DEFAULT_FLAGS, delete: true };
		expect(rsyncCreateBlocked(input({ flags: d }), facts())).toMatch(/Tick the box/);
		expect(rsyncCreateBlocked(input({ flags: d, acceptDeletes: true }), facts())).toBeNull();
		expect(rsyncCreateStaticProblem(input({ schedule: { ...SCHEDULE, hour: '30' } }), ['tank'])).toMatch(/hour/);
	});
});

describe('rsyncEditBlocked and rsyncDeleteBlocked', () => {
	it('stops on an unreadable list, a missing task and a running one', () => {
		expect(rsyncEditBlocked({ id: 5, desc: 'x' }, null)).toMatch(/could not be read/);
		expect(rsyncEditBlocked({ id: 9, desc: 'x' }, [task()])).toMatch(/gone/);
		expect(rsyncEditBlocked({ id: 5, desc: 'x' }, [task({ job: job('RUNNING') })])).toMatch(/running/);
		expect(rsyncDeleteBlocked({ id: 5, confirm: 'scratch to file02' }, [task({ job: job('WAITING') })])).toMatch(/running/);
		expect(rsyncDeleteBlocked({ id: 5, confirm: 'scratch to file02' }, [task({ job: job('SUCCESS') })])).toBeNull();
	});
	it('wants a real change, and the tick when delete goes on; a finished job does not block', () => {
		const t = task({ job: job('SUCCESS') });
		expect(rsyncEditBlocked({ id: 5, desc: 'scratch to file02' }, [t])).toBe('Nothing to change.');
		expect(rsyncEditBlocked({ id: 5, flags: { delete: false } }, [t])).toBe('Nothing to change.');
		expect(rsyncEditBlocked({ id: 5, flags: { delete: true } }, [t])).toMatch(/Tick the box/);
		expect(rsyncEditBlocked({ id: 5, flags: { delete: true }, acceptDeletes: true }, [t])).toBeNull();
		expect(rsyncEditBlocked({ id: 5, schedule: { ...SCHEDULE, minute: '30' } }, [t])).toBeNull();
		expect(rsyncEditBlocked({ id: 5, schedule: { ...SCHEDULE, minute: '70' } }, [t])).toMatch(/minute/);
	});
	it('wants the task name typed to delete', () => {
		expect(rsyncDeleteBlocked({ id: 5, confirm: 'wrong' }, [task()])).toMatch(/Type the task's name/);
		expect(rsyncDeleteBlocked({ id: 5, confirm: ' scratch to file02 ' }, [task()])).toBeNull();
	});
});

describe('against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('rsynctask.create', () => ({ id: 11 }));
		server.handlers.set('rsynctask.update', () => ({}));
		server.handlers.set('rsynctask.delete', () => true);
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

	it('creates with exactly these parameters, nothing else, and audits the objects', async () => {
		const id = await runRsyncCreate(writer, actor, input({ path: '/mnt/tank/scratch/src/', remoteHost: ' kim@file02.lan ', desc: ' scratch ' }));
		expect(id).toBe(11);
		const call = server.calls.find((c) => c.method === 'rsynctask.create')!;
		expect(call.params).toEqual([
			{
				path: '/mnt/tank/scratch/src',
				user: 'nfs_user',
				mode: 'SSH',
				remotehost: 'kim@file02.lan',
				remoteport: 22,
				ssh_credentials: 7,
				remotepath: '/mnt/tank/backup',
				direction: 'PUSH',
				desc: 'scratch',
				schedule: { minute: '0', hour: '3', dom: '*', month: '*', dow: '*' },
				recursive: true,
				times: true,
				compress: true,
				archive: false,
				delete: false,
				preserveperm: false,
				preserveattr: false,
				delayupdates: true,
				enabled: false,
				validate_rpath: true
			}
		]);
		const keys = Object.keys((call.params as Array<Record<string, unknown>>)[0]!);
		for (const never of ['extra', 'ssh_keyscan', 'quiet', 'remotemodule', 'pre_script', 'post_script']) expect(keys).not.toContain(never);
		const targets = audit.map((l) => JSON.parse(l.slice(8)).target);
		expect(targets[0]).toBe('create rsync task scratch (/mnt/tank/scratch/src to kim@file02.lan:/mnt/tank/backup, as nfs_user)');
	});

	it('names a task that deletes in the audit target, and a pull the other way round', async () => {
		await runRsyncCreate(writer, actor, input({ direction: 'PULL', flags: { ...DEFAULT_FLAGS, delete: true }, acceptDeletes: true }));
		const target = audit.map((l) => JSON.parse(l.slice(8)).target)[0];
		expect(target).toBe('create rsync task scratch to file02 (file02.lan:/mnt/tank/backup to /mnt/tank/scratch/src, as nfs_user, deletes extra files)');
	});

	it('sends only what differs in an update, and the audit target names fields, not values', async () => {
		const t = task();
		const fields = await runRsyncEdit(writer, actor, { id: 5, desc: 'new name', schedule: { ...SCHEDULE, hour: '4' }, flags: { delete: true, compress: true, archive: true }, acceptDeletes: true }, t);
		expect(fields).toEqual(['description', 'schedule', 'archive', 'delete']);
		const call = server.calls.find((c) => c.method === 'rsynctask.update')!;
		expect(call.params).toEqual([5, { desc: 'new name', schedule: { minute: '0', hour: '4', dom: '*', month: '*', dow: '*' }, archive: true, delete: true }]);
		const target = audit.map((l) => JSON.parse(l.slice(8)).target)[0];
		expect(target).toBe('change rsync task scratch to file02 (description, schedule, archive, delete)');
		expect(target).not.toContain('new name');
	});

	it('deletes with the id and nothing else', async () => {
		await runRsyncDelete(writer, actor, task());
		expect(server.calls.find((c) => c.method === 'rsynctask.delete')!.params).toEqual([5]);
		expect(audit.map((l) => JSON.parse(l.slice(8)).target)[0]).toBe('delete rsync task scratch to file02');
	});
});

describe('allowlist', () => {
	it('lists rsync create, update and delete as writes, never as reads, and keeps the cloud sync ones off', () => {
		for (const m of ['rsynctask.create', 'rsynctask.update', 'rsynctask.delete', 'rsynctask.run']) {
			expect(isWriteMethod(m), m).toBe(true);
			expect(isReadMethod(m), m).toBe(false);
		}
		for (const m of ['cloudsync.create', 'cloudsync.delete', 'rsynctask.query_extra', 'rsynctask.run_onetime']) expect(isWriteMethod(m), m).toBe(false);
	});
});
