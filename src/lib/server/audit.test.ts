import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { audit, auditStatus, AuditUnavailable, closeAuditLog, openAuditLog, recentAudit, setAuditSink } from './audit.ts';
import { isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer, WriteRefused } from './writer.ts';

const user = { id: 'oid-1', name: 'Kim' };
const entry = (target: string) => ({ user, method: 'sharing.smb.update', action: 'change SMB share', target, outcome: 'ok' as const });
const lines = (path: string) => readFileSync(path, 'utf8').trim().split('\n');

/** A directory where the audit file should be: every open fails, on any platform. */
function blockedPath(dir: string): string {
	const path = join(dir, 'audit.jsonl');
	mkdirSync(path);
	return path;
}

describe('audit file', () => {
	let dir: string;
	let path: string;
	const out: string[] = [];

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'remora-audit-'));
		path = join(dir, 'sub', 'audit.jsonl');
		out.length = 0;
		setAuditSink((l) => out.push(l));
	});

	afterEach(() => {
		closeAuditLog();
		setAuditSink((l) => console.log(l));
		rmSync(dir, { recursive: true, force: true });
	});

	it('appends one JSON line per entry, creating the directory, and reloads them after a restart', () => {
		openAuditLog(path);
		expect(auditStatus()).toEqual({ durable: true, path, error: null });
		audit(entry("SMB share 'a'"));
		audit(entry("SMB share 'b'"));
		expect(lines(path).map((l) => JSON.parse(l).target)).toEqual(["SMB share 'a'", "SMB share 'b'"]);
		expect(out).toHaveLength(2);

		// A restart: memory starts empty, the file does not.
		closeAuditLog();
		openAuditLog(path);
		expect(recentAudit().map((e) => e.target)).toEqual(["SMB share 'b'", "SMB share 'a'"]);
	});

	it('skips a line cut short by a crash', () => {
		openAuditLog(path);
		audit(entry('kept'));
		closeAuditLog();
		writeFileSync(path, `${readFileSync(path, 'utf8')}{"at":"2026-12-04T1`);
		openAuditLog(path);
		expect(recentAudit().map((e) => e.target)).toEqual(['kept']);
		audit(entry('after'));
		expect(recentAudit(2).map((e) => e.target)).toEqual(['after', 'kept']);
	});

	it('rotates at the size limit, keeps the configured number of files, and reloads across the newest two', () => {
		openAuditLog(path, { maxBytes: 400, keep: 2 });
		for (let i = 0; i < 12; i++) audit(entry(`share ${i}`));
		expect(existsSync(`${path}.1`)).toBe(true);
		expect(existsSync(`${path}.2`)).toBe(true);
		expect(existsSync(`${path}.3`)).toBe(false);
		const newest = lines(path).map((l) => JSON.parse(l).target);
		expect(newest.at(-1)).toBe('share 11');
		closeAuditLog();
		openAuditLog(path, { maxBytes: 400, keep: 2 });
		const reloaded = recentAudit(100).map((e) => e.target);
		expect(reloaded[0]).toBe('share 11');
		expect(reloaded.length).toBeGreaterThan(newest.length);
	});

	it('reports a file it cannot write, throws on audit, and recovers once it can', () => {
		const blocked = blockedPath(dir);
		openAuditLog(blocked);
		expect(auditStatus().error).toBeTruthy();
		expect(() => audit(entry('lost'))).toThrow(AuditUnavailable);
		// Still on stdout, so nothing disappears silently.
		expect(out.some((l) => l.includes('lost'))).toBe(true);

		rmSync(blocked, { recursive: true, force: true });
		// Re-checked at most every 10 s.
		expect(auditStatus(Date.now() + 60_000).error).toBeNull();
		audit(entry('back'));
		expect(lines(blocked).map((l) => JSON.parse(l).target)).toEqual(['back']);
	});
});

describe('writer and the audit file', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	let dir: string;
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;

	beforeEach(async () => {
		dir = mkdtempSync(join(tmpdir(), 'remora-audit-'));
		setAuditSink(() => {});
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('sharing.smb.update', ([id]) => ({ id }));
		conn = new TrueNASConnection({ url: server.url, apiKey: 'write-key', allowInsecureTransport: true, isMethodAllowed: isWriteMethod, allowlistName: 'write', logger: quiet });
		conn.start();
		await conn.waitUntilReady(2000);
	});

	afterEach(async () => {
		closeAuditLog();
		setAuditSink((l) => console.log(l));
		await conn.stop();
		await server.close();
		rmSync(dir, { recursive: true, force: true });
	});

	it('refuses changes while the file is unwritable, and never calls TrueNAS', async () => {
		openAuditLog(blockedPath(dir));
		const writer = new Writer({ client: conn, authConfigured: true });
		expect(writer.availability()).toMatchObject({ enabled: false, reason: expect.stringContaining("audit log can't be written") });
		await expect(writer.run(user, 'sharing.smb.update', [4, { comment: 'x' }] as never, "SMB share 'a'")).rejects.toBeInstanceOf(WriteRefused);
		expect(server.calls.some((c) => c.method === 'sharing.smb.update')).toBe(false);
	});

	it('writes "requested" before the call and the outcome after it, without parameters', async () => {
		const path = join(dir, 'audit.jsonl');
		openAuditLog(path);
		const writer = new Writer({ client: conn, authConfigured: true });
		await writer.run(user, 'sharing.smb.update', [4, { comment: 'secret-ish' }] as never, "SMB share 'a' (id 4)");
		expect(lines(path).map((l) => JSON.parse(l).outcome)).toEqual(['requested', 'ok']);
		expect(readFileSync(path, 'utf8')).not.toContain('secret-ish');
	});
});
