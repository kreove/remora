import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { allowAdminLogin } from './admin-login.ts';
import { parsePowerInput, powerBlocked, powerParams, runPower, PowerError, POWER_DELAY_SECONDS, type PowerInput } from './power.ts';
import { InputError } from './shares.ts';
import { isBootstrapMethod, isPowerMethod, isReadMethod, isWriteMethod, MethodNotAllowed } from './truenas/allowlist.ts';
import { BootstrapSession } from './truenas/bootstrap-session.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';

const PASSWORD = 'Sup3r-secret-admin-pw';
const actor = { id: 'u1', name: 'Kim' };
const input = (over: Partial<PowerInput> = {}): PowerInput => ({ action: 'reboot', confirm: 'file03', admin: { username: 'truenas_admin', password: PASSWORD }, ...over });

describe('parsePowerInput', () => {
	const admin = { username: ' truenas_admin ', password: PASSWORD, otp: '123 456' };
	it('takes an action, the typed name and the login, and tidies them', () => {
		expect(parsePowerInput({ action: 'shutdown', confirm: ' file03 ', admin })).toEqual({ action: 'shutdown', confirm: 'file03', admin: { username: 'truenas_admin', password: PASSWORD, otp: '123456' } });
		expect(parsePowerInput({ action: 'reboot', admin: { username: 'a', password: 'b' } }).confirm).toBe('');
	});
	it('refuses any other action, extra keys (delay, force, reason) and a broken login', () => {
		for (const bad of [{ action: 'poweroff' }, { action: 'halt' }, { action: undefined }, { action: 5 }]) expect(() => parsePowerInput({ ...bad, admin })).toThrow(/restart or shut down/);
		for (const extra of [{ delay: 0 }, { force: true }, { reason: 'x' }, { server: 'a' }]) expect(() => parsePowerInput({ action: 'reboot', admin, ...extra }), JSON.stringify(extra)).toThrow(/Not accepted here/);
		expect(() => parsePowerInput({ action: 'reboot', admin: { ...admin, extra: 1 } })).toThrow(/Not accepted here/);
		expect(() => parsePowerInput({ action: 'reboot', admin: { username: '', password: 'x' } })).toThrow(/user name/);
		expect(() => parsePowerInput({ action: 'reboot', admin: { username: 'a', password: '' } })).toThrow(/password/);
		expect(() => parsePowerInput({ action: 'reboot', admin: { username: 'a', password: 'x', otp: 'abc' } })).toThrow(/6 to 8 digits/);
		expect(() => parsePowerInput({ action: 'reboot', confirm: 3, admin })).toThrow(InputError);
		expect(() => parsePowerInput(null)).toThrow(InputError);
		expect(() => parsePowerInput([])).toThrow(InputError);
	});
});

describe('powerBlocked and the call', () => {
	it('needs the host name typed exactly, from what TrueNAS reports', () => {
		expect(powerBlocked(input(), 'file03')).toBeNull();
		expect(powerBlocked(input({ confirm: '' }), 'file03')).toMatch(/Type the server's name, file03/);
		expect(powerBlocked(input({ confirm: 'FILE03' }), 'file03')).toMatch(/Type the server's name/);
		expect(powerBlocked(input(), null)).toMatch(/does not know/);
	});
	it('is a reason and a delay, nothing else', () => {
		expect(powerParams('reboot', actor)).toEqual(['Restart requested from Remora by Kim', { delay: POWER_DELAY_SECONDS }]);
		expect(powerParams('shutdown', { id: 'u', name: 'Ki\nm\u0000' })[0]).toBe('Shutdown requested from Remora by Ki m');
		expect(powerParams('shutdown', { id: 'u', name: ' ' })[0]).toMatch(/by an administrator$/);
	});
});

describe('the lists', () => {
	it('keeps the power methods on their own list: not for reads, writes or the setup session', () => {
		for (const m of ['system.reboot', 'system.shutdown']) {
			expect(isPowerMethod(m), m).toBe(true);
			expect(isReadMethod(m), m).toBe(false);
			expect(isWriteMethod(m), m).toBe(false);
			expect(isBootstrapMethod(m), m).toBe(false);
		}
		for (const m of ['api_key.create', 'user.create', 'pool.update', 'update.run', 'system.general.update', 'config.reset', 'failover.reboot.other_node']) expect(isPowerMethod(m), m).toBe(false);
	});
	it('limits logins to five per user in ten minutes', () => {
		const t = 1_000_000;
		for (let i = 0; i < 5; i++) expect(allowAdminLogin('limit-user', t + i)).toBe(true);
		expect(allowAdminLogin('limit-user', t + 10)).toBe(false);
		expect(allowAdminLogin('other-user', t + 10)).toBe(true);
		expect(allowAdminLogin('limit-user', t + 11 * 60_000)).toBe(true);
	});
});

describe('against a fake TrueNAS', () => {
	let server: FakeTrueNAS;
	let lines: string[];
	let roles: string[];
	let failCall: string | null;
	const entries = () => lines.map((l) => JSON.parse(l.slice(l.indexOf('{'))) as { method: string; outcome: string; target: string; server?: string; error?: string });
	const calls = (m: string) => server.calls.filter((c) => c.method === m);
	const run = (over: Partial<Parameters<typeof runPower>[0]> = {}, i: PowerInput = input()) =>
		runPower({
			actor,
			serverId: 'primary',
			primary: true,
			hostname: 'file03',
			target: { host: 'file03', fingerprint: '' },
			input: i,
			open: (_t, login) => BootstrapSession.open({ url: server.url, tls: {}, allowInsecureTransport: true, timeoutMs: 3000, purpose: 'power' }, login),
			...over
		});

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		lines = [];
		roles = ['FULL_ADMIN'];
		failCall = null;
		setAuditSink((l) => lines.push(l));
		const h = server.handlers;
		h.set('auth.login_ex', ([data], client) => {
			const d = data as { username: string; password: string };
			client.authenticated = d.username === 'truenas_admin' && d.password === PASSWORD;
			return client.authenticated ? { response_type: 'SUCCESS' } : { response_type: 'AUTH_ERR' };
		});
		h.set('auth.logout', () => true);
		h.set('auth.me', () => ({ pw_name: 'truenas_admin', privilege: { roles: { $set: roles } } }));
		for (const m of ['system.reboot', 'system.shutdown']) {
			h.set(m, () => {
				if (failCall === m) throw new Error(`${m} refused (${PASSWORD})`);
				return 9300;
			});
		}
	});
	afterEach(async () => {
		await server.close();
		setAuditSink((l) => console.log(l));
	});

	it('restarts: one login, the one call, audited requested then ok, no password anywhere', async () => {
		await run();
		expect(calls('auth.login_ex')).toHaveLength(1);
		expect(calls('system.reboot')).toEqual([{ method: 'system.reboot', params: ['Restart requested from Remora by Kim', { delay: POWER_DELAY_SECONDS }] }]);
		expect(calls('system.shutdown')).toHaveLength(0);
		expect(entries().map((e) => e.outcome)).toEqual(['requested', 'ok']);
		expect(entries()[0]?.target).toBe(`restart file03 in ${POWER_DELAY_SECONDS} seconds (as administrator truenas_admin)`);
		expect(entries()[0]?.server).toBeUndefined();
		expect(lines.join('\n')).not.toContain(PASSWORD);
		expect(calls('auth.logout')).toHaveLength(1);
	});

	it('shuts down with its own method, and stamps a server that is not the primary', async () => {
		await run({ serverId: 'file02', primary: false, hostname: 'file02' }, input({ action: 'shutdown', confirm: 'file02' }));
		expect(calls('system.shutdown')).toHaveLength(1);
		expect(calls('system.reboot')).toHaveLength(0);
		expect(entries().every((e) => e.method === 'system.shutdown' && e.server === 'file02')).toBe(true);
	});

	it('is refused for an account that is not a full administrator, before anything is requested', async () => {
		roles = ['READONLY_ADMIN', 'SHARING_ADMIN'];
		await expect(run()).rejects.toThrow(/not a full administrator/);
		expect(calls('system.reboot')).toHaveLength(0);
		expect(entries().map((e) => e.outcome)).toEqual(['failed']);
	});

	it('reports a refused login with the same words and audits the attempt, without the password', async () => {
		await expect(run({}, input({ admin: { username: 'truenas_admin', password: 'wrong-pass-123' } }))).rejects.toThrow(/name or password was not accepted/);
		expect(calls('system.reboot')).toHaveLength(0);
		expect(entries().map((e) => e.outcome)).toEqual(['failed']);
		expect(lines.join('\n')).not.toContain('wrong-pass-123');
	});

	it('sends nothing when the audit entry cannot be written', async () => {
		setAuditSink(() => {
			throw new Error('disk full');
		});
		await expect(run()).rejects.toBeInstanceOf(Error);
		expect(calls('system.reboot')).toHaveLength(0);
	});

	it('scrubs the password from TrueNAS\'s error text and audits the failure', async () => {
		failCall = 'system.reboot';
		const err = (await run().catch((e: unknown) => e)) as Error;
		expect(err).toBeInstanceOf(PowerError);
		expect(err.message).not.toContain(PASSWORD);
		expect(entries().map((e) => e.outcome)).toEqual(['requested', 'failed']);
		expect(lines.join('\n')).not.toContain(PASSWORD);
	});

	it('cannot call anything else on a power session', async () => {
		const s = await BootstrapSession.open({ url: server.url, tls: {}, allowInsecureTransport: true, purpose: 'power' }, input().admin);
		for (const m of ['user.create', 'api_key.create', 'system.general.update', 'update.run']) await expect(s.call(m, []), m).rejects.toBeInstanceOf(MethodNotAllowed);
		await s.close();
	});

	it('and a setup session cannot restart a server', async () => {
		const s = await BootstrapSession.open({ url: server.url, tls: {}, allowInsecureTransport: true }, input().admin);
		await expect(s.call('system.reboot', ['x'])).rejects.toBeInstanceOf(MethodNotAllowed);
		await expect(s.call('system.shutdown', ['x'])).rejects.toBeInstanceOf(MethodNotAllowed);
		await s.close();
	});
});
