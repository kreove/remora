import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { alertBlocked, parseAlertInput, runAlert } from './alert-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const U = '3f2b8c1e-5a4d-4e6f-9a7b-0c1d2e3f4a5b';

describe('input', () => {
	it('takes an action and a uuid, nothing else', () => {
		expect(parseAlertInput({ action: 'alert-dismiss', uuid: U })).toEqual({ action: 'alert-dismiss', uuid: U });
		expect(parseAlertInput({ action: 'alert-restore', uuid: U.toUpperCase() })).toEqual({ action: 'alert-restore', uuid: U });
		expect(() => parseAlertInput({ action: 'alert-dismiss', uuid: U, force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseAlertInput({ action: 'alert-delete', uuid: U })).toThrow(/Unknown alert action/);
		expect(() => parseAlertInput({ action: 'alert-dismiss', uuid: 'abc' })).toThrow(/Pick an alert/);
		expect(() => parseAlertInput({ action: 'alert-dismiss' })).toThrow(/Pick an alert/);
	});
});

describe('what stops a change', () => {
	const a = (dismissed: boolean) => [{ uuid: U, dismissed }];
	it('dismisses a live alert and restores a dismissed one, and nothing else', () => {
		expect(alertBlocked({ action: 'alert-dismiss', uuid: U }, a(false))).toBeNull();
		expect(alertBlocked({ action: 'alert-restore', uuid: U }, a(true))).toBeNull();
		expect(alertBlocked({ action: 'alert-dismiss', uuid: U }, a(true))).toMatch(/dismissed already/);
		expect(alertBlocked({ action: 'alert-restore', uuid: U }, a(false))).toMatch(/not dismissed/);
		expect(alertBlocked({ action: 'alert-dismiss', uuid: U }, [])).toMatch(/gone/);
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
		for (const m of ['alert.dismiss', 'alert.restore']) server.handlers.set(m, () => null);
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

	it('sends the uuid and nothing else, and audits the class and level, not the text', async () => {
		await runAlert(writer, actor, { action: 'alert-dismiss', uuid: U }, { klass: 'SMART', level: 'WARNING' });
		await runAlert(writer, actor, { action: 'alert-restore', uuid: U }, { klass: 'SMART', level: 'WARNING' });
		expect(server.calls.filter((c) => c.method === 'alert.dismiss')).toEqual([{ method: 'alert.dismiss', params: [U] }]);
		expect(server.calls.filter((c) => c.method === 'alert.restore')).toEqual([{ method: 'alert.restore', params: [U] }]);
		expect(audit.map((l) => JSON.parse(l.slice(8)).target)).toEqual(['dismiss alert SMART, warning', 'dismiss alert SMART, warning', 'restore alert SMART, warning', 'restore alert SMART, warning']);
	});
});

describe('allowlist', () => {
	it('allows dismiss and restore on the write connection only, and no other alert method', () => {
		for (const m of ['alert.dismiss', 'alert.restore']) {
			expect(isWriteMethod(m)).toBe(true);
			expect(isReadMethod(m)).toBe(false);
		}
		for (const m of ['alert.list', 'alert.policy.update', 'alert.service.create', 'alert.service.update', 'alert.service.delete', 'alert.service.test', 'alert.oneshot_create', 'alert.oneshot_delete']) {
			expect(isWriteMethod(m)).toBe(false);
		}
	});
});
