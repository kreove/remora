import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../live.ts';
import { findApp, parseUpgradeInput, startApp, stopApp, upgradeApp } from './apps.ts';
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
		for (const m of ['app.start', 'app.stop', 'app.upgrade']) server.handlers.set(m, () => ++nextJob);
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
