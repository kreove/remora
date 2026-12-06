import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../live.ts';
import {
	appDeleteBlocked,
	appRollbackBlocked,
	deleteApp,
	findApp,
	imageUpdateBlocked,
	parseDeleteInput,
	parseRollbackInput,
	parseUpgradeInput,
	restartApp,
	restartBlocked,
	rollbackApp,
	startApp,
	stopApp,
	updateImages,
	upgradeApp
} from './apps.ts';
import { setAuditSink } from './audit.ts';
import { InputError } from './shares.ts';
import { isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const rustfs = { name: 'rustfs', state: 'RUNNING', version: '1.1.31', upgrade_available: true } as App;

describe('upgrade input', () => {
	it('takes an exact version and the snapshot choice', () => {
		expect(parseUpgradeInput({ version: '1.1.47', snapshot: true })).toEqual({ version: '1.1.47', snapshot: true });
	});
	it('refuses "latest", malformed versions and anything else (like values)', () => {
		expect(() => parseUpgradeInput({ version: 'latest', snapshot: true })).toThrow(/exact version/);
		expect(() => parseUpgradeInput({ version: '1.0; rm -rf /', snapshot: true })).toThrow(InputError);
		expect(() => parseUpgradeInput({ version: '1.1.47' })).toThrow(/snapshot/);
		expect(() => parseUpgradeInput({ version: '1.1.47', snapshot: true, values: { a: 1 } })).toThrow(/Not accepted here: values/);
	});
	it('finds installed apps by name only', () => {
		expect(findApp([rustfs], 'rustfs')).toBe(rustfs);
		expect(findApp([rustfs], 'plex')).toBeNull();
		expect(findApp([rustfs], undefined)).toBeNull();
	});
});

describe('restart, images, rollback and delete rules', () => {
	const app = (o: object) => ({ name: 'rustfs', state: 'RUNNING', version: '1.1.31', custom_app: false, ...o }) as App;
	it('restarts only a running or crashed app, and refreshes images only for a running one', () => {
		expect(restartBlocked(app({}))).toBeNull();
		expect(restartBlocked(app({ state: 'CRASHED' }))).toBeNull();
		expect(restartBlocked(app({ state: 'STOPPED' }))).toMatch(/Start a stopped app instead/);
		expect(imageUpdateBlocked(app({}))).toBeNull();
		expect(imageUpdateBlocked(app({ state: 'CRASHED' }))).toMatch(/start it first/);
	});
	it('rolls back only to a version TrueNAS lists now, never the current one, never a custom app', () => {
		const versions = ['1.1.30', '1.1.29'];
		expect(appRollbackBlocked(app({}), '1.1.30', versions)).toBeNull();
		expect(appRollbackBlocked(app({}), '1.0.0', versions)).toMatch(/does not list 1.0.0/);
		expect(appRollbackBlocked(app({}), '1.1.31', ['1.1.31'])).toMatch(/already on/);
		expect(appRollbackBlocked(app({ custom_app: true }), '1.1.30', versions)).toMatch(/custom app/);
		expect(appRollbackBlocked(app({ state: 'DEPLOYING' }), '1.1.30', versions)).toMatch(/wait for it/);
	});
	it('takes an exact version for a rollback and nothing else', () => {
		expect(parseRollbackInput({ version: '1.1.30', snapshot: false })).toEqual({ version: '1.1.30', snapshot: false });
		expect(() => parseRollbackInput({ version: 'latest', snapshot: true })).toThrow(/exact version/);
		expect(() => parseRollbackInput({ version: '1.1.30' })).toThrow(/snapshot/);
		expect(() => parseRollbackInput({ version: '1.1.30', snapshot: true, values: {} })).toThrow(/Not accepted here: values/);
	});
	it('deletes only a stopped, ordinary app whose name was typed again', () => {
		expect(appDeleteBlocked(app({ state: 'STOPPED' }), 'rustfs')).toBeNull();
		expect(appDeleteBlocked(app({ state: 'STOPPED' }), 'rustf')).toMatch(/Type rustfs exactly/);
		expect(appDeleteBlocked(app({ state: 'RUNNING' }), 'rustfs')).toMatch(/Stop rustfs first/);
		expect(appDeleteBlocked(app({ state: 'STOPPED', custom_app: true }), 'rustfs')).toMatch(/custom app/);
	});
	it('refuses force options and unknown fields on delete', () => {
		expect(parseDeleteInput({ confirm: 'rustfs', removeImages: false, removeData: true })).toEqual({ confirm: 'rustfs', removeImages: false, removeData: true });
		expect(() => parseDeleteInput({ confirm: 'rustfs', removeImages: false, removeData: false, force_remove_ix_volumes: true })).toThrow(/Not accepted here: force_remove_ix_volumes/);
		expect(() => parseDeleteInput({ confirm: '', removeImages: false, removeData: false })).toThrow(/Type the app/);
		expect(() => parseDeleteInput({ confirm: 'rustfs' })).toThrow(/true or false/);
	});
});

describe('app actions against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];
	let nextJob = 100;

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		for (const m of ['app.start', 'app.stop', 'app.upgrade', 'app.redeploy', 'app.pull_images', 'app.rollback', 'app.delete']) server.handlers.set(m, () => ++nextJob);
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

	it('starts and stops by name and returns the job id', async () => {
		const started = await startApp(writer, actor, rustfs);
		expect(server.calls.at(-1)).toEqual({ method: 'app.start', params: ['rustfs'] });
		expect(started.jobId).toBe(nextJob);
		await stopApp(writer, actor, rustfs);
		expect(server.calls.at(-1)).toEqual({ method: 'app.stop', params: ['rustfs'] });
	});

	it('upgrades to the exact version, with the snapshot choice, and never sends values', async () => {
		await upgradeApp(writer, actor, rustfs, { version: '1.1.47', snapshot: true });
		expect(server.calls.at(-1)).toEqual({ method: 'app.upgrade', params: ['rustfs', { app_version: '1.1.47', snapshot_hostpaths: true }] });
		expect(audit.at(-1)).toContain(`"target":"app 'rustfs' from 1.1.31 to 1.1.47 (host paths snapshotted first)","outcome":"started"`);
	});

	it('restarts, refreshes images, rolls back and deletes with exactly the options listed', async () => {
		await restartApp(writer, actor, rustfs);
		expect(server.calls.at(-1)).toEqual({ method: 'app.redeploy', params: ['rustfs'] });
		await updateImages(writer, actor, rustfs);
		expect(server.calls.at(-1)).toEqual({ method: 'app.pull_images', params: ['rustfs', { redeploy: true }] });
		await rollbackApp(writer, actor, rustfs, { version: '1.1.30', snapshot: true });
		expect(server.calls.at(-1)).toEqual({ method: 'app.rollback', params: ['rustfs', { app_version: '1.1.30', rollback_snapshot: true }] });
		await deleteApp(writer, actor, rustfs, { confirm: 'rustfs', removeImages: false, removeData: false });
		// never force_remove_custom_app or force_remove_ix_volumes
		expect(server.calls.at(-1)).toEqual({ method: 'app.delete', params: ['rustfs', { remove_images: false, remove_ix_volumes: false }] });
		expect(audit.at(-1)).toContain(`"target":"app 'rustfs'"`);
	});

	it('audits how a started job ended, once', async () => {
		const { jobId } = await upgradeApp(writer, actor, rustfs, { version: '1.1.47', snapshot: false });
		expect(writer.watchedJobs()).toEqual([jobId]);
		writer.observeJob({ id: jobId, state: 'RUNNING' });
		// "requested" before the call, "started" after it.
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'started']);
		writer.observeJob({ id: jobId, state: 'FAILED', error: 'image pull failed' });
		expect(audit.at(-1)).toContain('"outcome":"failed"');
		expect(audit.at(-1)).toContain('"error":"image pull failed"');
		writer.observeJob({ id: jobId, state: 'FAILED' });
		expect(audit).toHaveLength(3);
		expect(writer.watchedJobs()).toEqual([]);
	});

	it('ignores jobs it did not start', async () => {
		writer.observeJob({ id: 9999, state: 'SUCCESS' });
		expect(audit).toHaveLength(0);
	});
});

describe('job outcomes across a reconnect', () => {
	it('records jobs still running at a reconnect as unknown', async () => {
		const server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('app.upgrade', () => 555);
		const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
		const conn = new TrueNASConnection({ url: server.url, apiKey: 'write-key', allowInsecureTransport: true, isMethodAllowed: isWriteMethod, allowlistName: 'write', logger: quiet, backoff: { initialMs: 10, maxMs: 20 } });
		const writer = new Writer({ client: conn, authConfigured: true });
		const lines: string[] = [];
		setAuditSink((l) => lines.push(l));
		try {
			conn.start();
			await conn.waitUntilReady(2000);
			await upgradeApp(writer, { id: 'oid-1', name: 'Kim' }, rustfs, { version: '1.1.47', snapshot: true });
			server.dropAll();
			await new Promise((r) => setTimeout(r, 300));
			expect(conn.state).toBe('ready');
			expect(lines.at(-1)).toContain('"outcome":"unknown"');
			expect(lines.at(-1)).toContain('"jobId":555');
			expect(writer.watchedJobs()).toEqual([]);
		} finally {
			setAuditSink((l) => console.log(l));
			await conn.stop();
			await server.close();
		}
	});
});
