import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { controlService, parseServiceInput, serviceBlocked, toServiceTarget, type ServiceInput, parseServiceBootInput, serviceBootBlocked, setServiceBoot } from './service-writes.ts';
import { InputError } from './shares.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const input = (o: Partial<ServiceInput> = {}): ServiceInput => ({ service: 'cifs', action: 'restart', confirm: 'cifs', ...o });
const running = { service: 'cifs', state: 'RUNNING', enabled: true };
const stopped = { service: 'cifs', state: 'STOPPED', enabled: true };

describe('service input', () => {
	it('takes any service name, an action and the typed confirmation, nothing else', () => {
		expect(parseServiceInput({ service: 'nfs', action: 'stop', confirm: ' nfs ' })).toEqual({ service: 'nfs', action: 'stop', confirm: 'nfs' });
		expect(parseServiceInput({ service: 'cifs', action: 'start' })).toEqual({ service: 'cifs', action: 'start', confirm: '' });
		for (const service of ['ssh', 'ftp', 'ups', 'snmp', 'openvpn_server']) expect(parseServiceInput({ service, action: 'start' }).service).toBe(service);
	});

	it('refuses a name that is not a service name, other actions and extra keys', () => {
		for (const service of ['', 'CIFS', 'cifs ', '../x', 'a b', 'x;y', '1ssh', 'a'.repeat(41), 3, null]) {
			expect(() => parseServiceInput({ service, action: 'start' }), String(service)).toThrow(InputError);
		}
		for (const action of ['reload', 'RESTART', 'enable', 'disable', '', null]) expect(() => parseServiceInput({ service: 'nfs', action })).toThrow(/start, stop or restart/);
		expect(() => parseServiceInput({ service: 'nfs', action: 'start', enable: false })).toThrow(/Not accepted here: enable/);
		expect(() => parseServiceInput(null)).toThrow(InputError);
		expect(() => parseServiceInput([])).toThrow(InputError);
	});
});

describe('toServiceTarget', () => {
	it('reads state and the boot setting from a fresh answer', () => {
		expect(toServiceTarget([{ service: 'nfs', state: 'RUNNING', enable: true }], 'nfs')).toEqual({ service: 'nfs', state: 'RUNNING', enabled: true });
		expect(toServiceTarget([{ service: 'nfs' }], 'nfs')).toEqual({ service: 'nfs', state: 'UNKNOWN', enabled: false });
	});

	it('is null for a service that is not there, and copes with junk', () => {
		expect(toServiceTarget([{ service: 'ssh' }], 'nfs')).toBeNull();
		expect(toServiceTarget(null, 'nfs')).toBeNull();
		expect(toServiceTarget([null, 4], 'nfs')).toBeNull();
	});
});

describe('serviceBlocked', () => {
	it('starts only a service that is not running', () => {
		expect(serviceBlocked(input({ action: 'start', confirm: '' }), stopped)).toBeNull();
		expect(serviceBlocked(input({ action: 'start', confirm: '' }), running)).toMatch(/already running/);
	});

	it('stops and restarts only a running service, with its name typed', () => {
		expect(serviceBlocked(input({ action: 'stop' }), running)).toBeNull();
		expect(serviceBlocked(input({ action: 'restart' }), running)).toBeNull();
		expect(serviceBlocked(input({ action: 'stop' }), stopped)).toMatch(/not running/);
		expect(serviceBlocked(input({ action: 'restart' }), stopped)).toMatch(/not running/);
		expect(serviceBlocked(input({ action: 'stop', confirm: '' }), running)).toMatch(/Type the service's name \(cifs\)/);
		expect(serviceBlocked(input({ action: 'restart', confirm: 'nfs' }), running)).toMatch(/Type the service's name/);
	});

	it('says so when TrueNAS has no such service', () => {
		expect(serviceBlocked(input({ service: 'nfs', action: 'start', confirm: '' }), null)).toMatch(/no NFS service/);
	});
});

describe('the allowlist', () => {
	it('lists start, stop, restart and update for writes only, and nothing else about services', () => {
		for (const m of ['service.start', 'service.stop', 'service.restart', 'service.update']) {
			expect(isWriteMethod(m), m).toBe(true);
			expect(isReadMethod(m), m).toBe(false);
		}
		for (const m of ['service.reload', 'service.control', 'smb.update', 'nfs.update', 'ssh.update']) expect(isWriteMethod(m), m).toBe(false);
	});
});

describe('service control against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		for (const m of ['service.start', 'service.stop', 'service.restart']) server.handlers.set(m, () => true);
		server.handlers.set('service.update', () => 7);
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

	it('sends the service and silent:false, nothing about boot or HA', async () => {
		await controlService(writer, actor, input({ service: 'nfs', action: 'restart' }));
		expect(server.calls.at(-1)).toEqual({ method: 'service.restart', params: ['nfs', { silent: false }] });
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok']);
		expect(audit.at(-1)).toContain('"target":"restart NFS service"');
	});

	it('uses the matching method for start and stop', async () => {
		await controlService(writer, actor, input({ action: 'start', confirm: '' }));
		expect(server.calls.at(-1)).toEqual({ method: 'service.start', params: ['cifs', { silent: false }] });
		await controlService(writer, actor, input({ action: 'stop' }));
		expect(server.calls.at(-1)).toEqual({ method: 'service.stop', params: ['cifs', { silent: false }] });
	});

	it('audits a failure as failed', async () => {
		server.handlers.set('service.restart', () => {
			throw new Error('could not restart');
		});
		await expect(controlService(writer, actor, input())).rejects.toThrow();
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'failed']);
	});
});

describe('the boot setting', () => {
	const target = (enabled: boolean) => ({ service: 'nfs', state: 'RUNNING', enabled });

	it('takes any service name and a boolean, nothing else', () => {
		expect(parseServiceBootInput({ service: 'cifs', enable: true })).toEqual({ service: 'cifs', enable: true });
		expect(parseServiceBootInput({ service: 'nfs', enable: false })).toEqual({ service: 'nfs', enable: false });
		expect(parseServiceBootInput({ service: 'ssh', enable: true })).toEqual({ service: 'ssh', enable: true });
		expect(() => parseServiceBootInput({ service: 'SSH', enable: true })).toThrow(/Name the service/);
		expect(() => parseServiceBootInput({ service: 'nfs', enable: 'yes' })).toThrow(/true or false/);
		expect(() => parseServiceBootInput({ service: 'nfs' })).toThrow(/true or false/);
		expect(() => parseServiceBootInput({ service: 'nfs', enable: true, state: 'RUNNING' })).toThrow(/Not accepted here: state/);
		expect(() => parseServiceBootInput(null)).toThrow(InputError);
		expect(() => parseServiceBootInput([])).toThrow(InputError);
	});

	it('is refused when it already is what was asked, or the service is missing', () => {
		expect(serviceBootBlocked({ service: 'nfs', enable: true }, target(true))).toMatch(/already starts at boot/);
		expect(serviceBootBlocked({ service: 'nfs', enable: false }, target(false))).toMatch(/already does not start at boot/);
		expect(serviceBootBlocked({ service: 'nfs', enable: true }, target(false))).toBeNull();
		expect(serviceBootBlocked({ service: 'nfs', enable: false }, target(true))).toBeNull();
		expect(serviceBootBlocked({ service: 'cifs', enable: true }, null)).toMatch(/no SMB service/);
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
			server.handlers.set('service.update', () => 7);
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

		it('sends the service and only enable, and audits it', async () => {
			await setServiceBoot(writer, actor, { service: 'nfs', enable: true });
			expect(server.calls.at(-1)).toEqual({ method: 'service.update', params: ['nfs', { enable: true }] });
			expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok']);
			expect(audit.at(-1)).toContain('"target":"NFS service starts at boot"');
			await setServiceBoot(writer, actor, { service: 'cifs', enable: false });
			expect(server.calls.at(-1)).toEqual({ method: 'service.update', params: ['cifs', { enable: false }] });
			expect(audit.at(-1)).toContain('"target":"SMB service no longer starts at boot"');
		});
	});
});
