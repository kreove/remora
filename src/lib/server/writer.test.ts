import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { isReadMethod, isWriteMethod, MethodNotAllowed } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer, WriteRefused } from './writer.ts';

const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
const actor = { id: 'oid-1', name: 'Kim' };

describe('allowlists', () => {
	it('keeps reads and writes apart', () => {
		expect(isReadMethod('sharing.smb.query')).toBe(true);
		expect(isReadMethod('sharing.smb.update')).toBe(false);
		expect(isWriteMethod('sharing.smb.update')).toBe(true);
		expect(isWriteMethod('sharing.smb.query')).toBe(false);
		expect(isWriteMethod('pool.dataset.set_quota')).toBe(true); // user and group quotas only (quota-writes.ts); the allowlist cannot tell the type, so the file does
		expect(isWriteMethod('pool.dataset.change_key')).toBe(false);
		expect(isWriteMethod('auth.login_with_api_key')).toBe(true);
	});
});

describe('Writer', () => {
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let lines: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('sharing.smb.update', ([id, data]) => ({ id, ...(data as object) }));
		server.handlers.set('app.stop', () => 42);
		server.handlers.set('sharing.smb.delete', () => {
			throw new Error('share is in use');
		});
		conn = new TrueNASConnection({
			url: server.url,
			apiKey: 'write-key',
			allowInsecureTransport: true,
			isMethodAllowed: isWriteMethod,
			allowlistName: 'write',
			logger: quiet
		});
		conn.start();
		await conn.waitUntilReady(2000);
		lines = [];
		setAuditSink((l) => lines.push(l));
	});

	afterEach(async () => {
		await conn.stop();
		await server.close();
		setAuditSink((l) => console.log(l));
	});

	it('refuses every write when sign-in is not configured, and audits the refusal', async () => {
		const writer = new Writer({ client: conn, authConfigured: false });
		await expect(writer.run(actor, 'sharing.smb.update', [4, { enabled: false }], "SMB share 'media'")).rejects.toBeInstanceOf(WriteRefused);
		expect(server.calls.map((c) => c.method)).not.toContain('sharing.smb.update');
		expect(lines.at(-1)).toContain('"outcome":"refused"');
	});

	it('refuses without a write connection', async () => {
		const writer = new Writer({ client: null, authConfigured: true, reason: 'No write key' });
		expect(writer.availability()).toEqual({ enabled: false, reason: 'No write key' });
		await expect(writer.run(actor, 'app.stop', ['plex'], "app 'plex'")).rejects.toThrow('No write key');
	});

	it('runs an allowed write and audits who, what and the outcome, but never the parameters', async () => {
		const writer = new Writer({ client: conn, authConfigured: true });
		const { result } = await writer.run(actor, 'sharing.smb.update', [4, { comment: 'secret-ish-value' }], "SMB share 'media' (id 4)");
		expect(result).toMatchObject({ id: 4 });
		const entry = JSON.parse(lines.at(-1)!.replace('[audit] ', ''));
		expect(entry).toMatchObject({ user: actor, method: 'sharing.smb.update', action: 'change SMB share', target: "SMB share 'media' (id 4)", outcome: 'ok' });
		expect(lines.join('\n')).not.toContain('secret-ish-value');
	});

	it('puts the server on every audit entry when the writer belongs to a server other than the primary', async () => {
		const writer = new Writer({ client: conn, authConfigured: true, server: 'nas2' });
		await writer.run(actor, 'sharing.smb.update', [4, { enabled: false }], "SMB share 'media'");
		const entries = lines.map((l) => JSON.parse(l.replace('[audit] ', '')));
		expect(entries.map((e) => [e.outcome, e.server])).toEqual([['requested', 'nas2'], ['ok', 'nas2']]);
		// the primary's entries carry no server, as before
		lines.length = 0;
		await new Writer({ client: conn, authConfigured: true }).run(actor, 'sharing.smb.update', [4, { enabled: true }], "SMB share 'media'");
		expect(lines.join('\n')).not.toContain('"server"');
	});

	it('returns the job id of job methods', async () => {
		const writer = new Writer({ client: conn, authConfigured: true });
		const { jobId } = await writer.run(actor, 'app.stop', ['plex'], "app 'plex'");
		expect(jobId).toBe(42);
		expect(lines.at(-1)).toContain('"outcome":"started"');
		expect(lines.at(-1)).toContain('"jobId":42');
	});

	it('audits failures with the reason', async () => {
		const writer = new Writer({ client: conn, authConfigured: true });
		await expect(writer.run(actor, 'sharing.smb.delete', [4], "SMB share 'media'")).rejects.toThrow('share is in use');
		expect(lines.at(-1)).toContain('"outcome":"failed"');
		expect(lines.at(-1)).toContain('share is in use');
	});

	it('cannot read through the write connection', async () => {
		await expect(conn.call('pool.query')).rejects.toBeInstanceOf(MethodNotAllowed);
	});
});
