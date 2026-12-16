import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GeneralSettings, NtpServer, SysSettingsResponse } from '../sys-settings.ts';
import { setAuditSink } from './audit.ts';
import { listenCovers, parseSysInput, runSimple, runWebAccess, sysBlocked, type SysInput, type SysState, type WebEnv, type WebTiming } from './sys-settings-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const general: GeneralSettings = {
	timezone: 'Europe/Copenhagen', kbdmap: 'dk', usageCollection: false, dsAuth: true, certificateName: 'truenas_default',
	httpPort: 80, httpsPort: 443, httpsRedirect: true, protocols: ['TLSv1.2', 'TLSv1.3'], addresses: ['0.0.0.0'], v6addresses: ['::'], allowlist: []
};
const ntp: NtpServer[] = [
	{ id: 1, address: 'pool.ntp.org', burst: false, iburst: true, prefer: false, minpoll: 6, maxpoll: 10, nts: false },
	{ id: 2, address: 'time.example.com', burst: false, iburst: true, prefer: true, minpoll: 6, maxpoll: 10, nts: false }
];
const settings = (o: Partial<SysSettingsResponse> = {}): SysSettingsResponse => ({
	general, ntp, timezones: [{ id: 'Europe/Copenhagen', label: 'Europe/Copenhagen' }, { id: 'UTC', label: 'UTC' }], keymaps: [{ id: 'dk', label: 'Danish' }, { id: 'us', label: 'US' }],
	addressChoices: { v4: ['0.0.0.0', '10.0.0.5'], v6: ['::'] }, problems: [], readAt: 0, ...o
});
const state = (o: Partial<SysState> = {}): SysState => ({ settings: settings(), host: 'nas.lan', canSetHost: true, remoraAddresses: ['10.0.0.5'], ...o });
const web = (o: Record<string, unknown> = {}) => ({ action: 'web-access', httpPort: 80, httpsPort: 443, httpsRedirect: true, protocols: ['TLSv1.2', 'TLSv1.3'], addresses: ['0.0.0.0'], v6addresses: ['::'], allowlist: [], acceptCut: false, ...o }) as SysInput;

describe('input', () => {
	it('takes each action’s own keys only', () => {
		expect(() => parseSysInput({ action: 'locale', timezone: 'UTC', ui_consolemsg: true })).toThrow(/Not accepted here: ui_consolemsg/);
		expect(() => parseSysInput({ ...web(), ui_certificate: 1 })).toThrow(/Not accepted here: ui_certificate/);
		expect(() => parseSysInput({ action: 'ntp-create', address: 'a.b', force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseSysInput({ action: 'ntp-update', id: 1, force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseSysInput({ action: 'advanced' })).toThrow(/Unknown system settings action/);
		expect(() => parseSysInput({ action: 'locale', timezone: 5 })).toThrow(/must be text/);
		expect(() => parseSysInput({ action: 'web-access', httpPort: '80' })).toThrow(/whole number/);
		expect(parseSysInput({ action: 'ntp-create', address: ' pool.ntp.org ' })).toMatchObject({ address: 'pool.ntp.org', iburst: true, minpoll: 6, maxpoll: 10, nts: false });
	});
});

describe('what stops a change', () => {
	it('locale: choices from the server, and a change', () => {
		expect(sysBlocked({ action: 'locale', timezone: 'UTC' }, state())).toBeNull();
		expect(sysBlocked({ action: 'locale', timezone: 'Mars/Base' }, state())).toMatch(/not a time zone/);
		expect(sysBlocked({ action: 'locale', kbdmap: 'xx' }, state())).toMatch(/not a keyboard layout/);
		expect(sysBlocked({ action: 'locale', timezone: 'Europe/Copenhagen' }, state())).toBe('Nothing to change.');
		expect(sysBlocked({ action: 'locale', timezone: 'UTC' }, state({ settings: settings({ general: null }) }))).toMatch(/could not be read/);
	});
	it('switches: directory logins off needs the tick', () => {
		expect(sysBlocked({ action: 'switches', usageCollection: true, acceptDsAuthOff: false }, state())).toBeNull();
		expect(sysBlocked({ action: 'switches', dsAuth: false, acceptDsAuthOff: false }, state())).toMatch(/Tick the box/);
		expect(sysBlocked({ action: 'switches', dsAuth: false, acceptDsAuthOff: true }, state())).toBeNull();
		expect(sysBlocked({ action: 'switches', dsAuth: true, usageCollection: false, acceptDsAuthOff: false }, state())).toBe('Nothing to change.');
	});
	it('NTP: valid, unique, NTS needs the tick, delete needs the name, the last one a tick', () => {
		const create = (o = {}): SysInput => ({ action: 'ntp-create', address: 'ntp3.example.com', burst: false, iburst: true, prefer: false, minpoll: 6, maxpoll: 10, nts: false, acceptNts: false, ...o });
		expect(sysBlocked(create(), state())).toBeNull();
		expect(sysBlocked(create({ address: 'POOL.ntp.org' }), state())).toMatch(/already/);
		expect(sysBlocked(create({ address: 'a b' }), state())).toMatch(/name or IP/);
		expect(sysBlocked(create({ nts: true }), state())).toMatch(/NTS/);
		expect(sysBlocked(create({ nts: true, acceptNts: true }), state())).toBeNull();
		expect(sysBlocked(create(), state({ settings: settings({ ntp: null }) }))).toMatch(/could not be read/);
		expect(sysBlocked({ action: 'ntp-update', id: 1, changes: { prefer: true }, acceptNts: false }, state())).toBeNull();
		expect(sysBlocked({ action: 'ntp-update', id: 1, changes: { prefer: false }, acceptNts: false }, state())).toBe('Nothing to change.');
		expect(sysBlocked({ action: 'ntp-update', id: 1, changes: { address: 'time.example.com' }, acceptNts: false }, state())).toMatch(/already/);
		expect(sysBlocked({ action: 'ntp-update', id: 9, changes: { prefer: true }, acceptNts: false }, state())).toMatch(/gone/);
		expect(sysBlocked({ action: 'ntp-update', id: 1, changes: { minpoll: 12 }, acceptNts: false }, state())).toMatch(/lower than/);
		expect(sysBlocked({ action: 'ntp-delete', id: 1, confirm: 'pool.ntp.org', acceptLast: false }, state())).toBeNull();
		expect(sysBlocked({ action: 'ntp-delete', id: 1, confirm: 'x', acceptLast: false }, state())).toMatch(/Type the server's address/);
		expect(sysBlocked({ action: 'ntp-delete', id: 1, confirm: 'pool.ntp.org', acceptLast: false }, state({ settings: settings({ ntp: [ntp[0]!] }) }))).toMatch(/only NTP server/);
	});
	it('web access: nothing, cutting fields need the tick, a port change needs a server Remora can follow', () => {
		expect(sysBlocked(web(), state())).toBe('Nothing to change.');
		expect(sysBlocked(web({ httpsRedirect: false }), state())).toBeNull();
		expect(sysBlocked(web({ httpsPort: 8443 }), state())).toMatch(/Tick the box.*HTTPS port/);
		expect(sysBlocked(web({ httpsPort: 8443, acceptCut: true }), state())).toBeNull();
		expect(sysBlocked(web({ httpsPort: 8443, acceptCut: true }), state({ canSetHost: false }))).toMatch(/could not follow/);
		expect(sysBlocked(web({ httpsPort: 8443, acceptCut: true }), state({ host: 'nas.lan:9000' }))).toMatch(/not the HTTPS port TrueNAS reports/);
		expect(sysBlocked(web({ httpsPort: 22, acceptCut: true }), state())).toMatch(/SSH/);
		expect(sysBlocked(web({ allowlist: ['10.0.0.0/8'] }), state())).toMatch(/Tick the box/);
		expect(sysBlocked(web({ protocols: ['TLSv1'], acceptCut: true }), state())).toMatch(/Keep TLS 1.2 or 1.3/);
	});
	it('web access: listen addresses must still cover the address Remora uses', () => {
		const only = (a: string[], v6 = ['::']) => web({ addresses: a, v6addresses: v6, acceptCut: true });
		expect(sysBlocked(only(['10.0.0.5']), state())).toBeNull();
		expect(sysBlocked(only(['10.0.0.6']), state({ settings: settings({ addressChoices: { v4: ['0.0.0.0', '10.0.0.5', '10.0.0.6'], v6: ['::'] } }) }))).toMatch(/no longer cover 10.0.0.5/);
		expect(sysBlocked(only(['10.0.0.5']), state({ remoraAddresses: [] }))).toMatch(/could not work out/);
		expect(listenCovers(['0.0.0.0'], ['::'], ['10.0.0.5'])).toBe(true);
		expect(listenCovers(['10.0.0.9'], [], ['10.0.0.5'])).toBe(false);
		expect(listenCovers(['10.0.0.9'], ['::'], ['fd00::5'])).toBe(true);
		expect(listenCovers(['0.0.0.0'], ['fd00::1'], ['fd00::5'])).toBe(false);
	});
});

describe('against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];
	const last = () => server.calls.at(-1)!;
	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		for (const m of ['system.general.update', 'system.general.checkin', 'system.ntpserver.create', 'system.ntpserver.update', 'system.ntpserver.delete']) server.handlers.set(m, () => null);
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

	it('sends only the fields that differ', async () => {
		await runSimple(writer, actor, { action: 'locale', timezone: 'UTC', kbdmap: 'dk' }, state(), 'nas');
		expect(last()).toEqual({ method: 'system.general.update', params: [{ timezone: 'UTC' }] });
		await runSimple(writer, actor, { action: 'switches', usageCollection: true, dsAuth: true, acceptDsAuthOff: false }, state(), 'nas');
		expect(last().params).toEqual([{ usage_collection: true }]);
		await runSimple(writer, actor, { action: 'ntp-create', address: 'a.example.com', burst: false, iburst: true, prefer: false, minpoll: 6, maxpoll: 10, nts: false, acceptNts: false }, state(), 'nas');
		expect(last()).toEqual({ method: 'system.ntpserver.create', params: [{ address: 'a.example.com', burst: false, iburst: true, prefer: false, minpoll: 6, maxpoll: 10, nts: false }] });
		await runSimple(writer, actor, { action: 'ntp-update', id: 1, changes: { prefer: true, address: 'POOL.ntp.org', maxpoll: 11 }, acceptNts: false }, state(), 'nas');
		expect(last()).toEqual({ method: 'system.ntpserver.update', params: [1, { prefer: true, maxpoll: 11 }] });
		await runSimple(writer, actor, { action: 'ntp-delete', id: 2, confirm: 'time.example.com', acceptLast: false }, state(), 'nas');
		expect(last()).toEqual({ method: 'system.ntpserver.delete', params: [2] });
		expect(audit.at(-1)).toContain('delete NTP server time.example.com on nas');
	});

	// ---- web access ----
	const timing: WebTiming = { rollbackSeconds: 120, restartDelaySeconds: 5, probeMs: 100, reconnectMs: 100, verifyMs: 50, pollMs: 10 };
	function env(o: Partial<WebEnv> = {}): WebEnv & { hosts: string[] } {
		const hosts: string[] = [];
		let now = 0;
		return {
			hosts,
			currentHost: 'nas.lan',
			setHost: async (h) => void hosts.push(h),
			probe: async () => {},
			writerAfterRestart: async () => writer,
			readGeneral: async () => ({ ...general, httpsPort: 8443 }),
			sleep: async () => void (now += 10),
			now: () => now,
			...o
		};
	}
	const portChange = web({ httpsPort: 8443, acceptCut: true }) as Extract<SysInput, { action: 'web-access' }>;

	it('applies with the roll-back timer, follows the port, reads back and confirms', async () => {
		const e = env();
		await runWebAccess(writer, actor, portChange, state(), 'nas', e, timing);
		const calls = server.calls.filter((c) => c.method.startsWith('system.general'));
		expect(calls[0]).toEqual({ method: 'system.general.update', params: [{ ui_httpsport: 8443, ui_restart_delay: 5, rollback_timeout: 120 }] });
		expect(calls[1]!.method).toBe('system.general.checkin');
		expect(e.hosts).toEqual(['nas.lan:8443']);
		expect(audit.join('\n')).toContain('confirm the web interface access change (HTTPS port)');
	});
	it('does not confirm, and puts the address back, when the server cannot be reached', async () => {
		const e = env({ writerAfterRestart: async () => { throw new Error('no answer'); } });
		await expect(runWebAccess(writer, actor, portChange, state(), 'nas', e, timing)).rejects.toThrow(/did not confirm|not confirmed.*undoes the change by itself.*old address/s);
		expect(e.hosts).toEqual(['nas.lan:8443', 'nas.lan']);
		expect(server.calls.some((c) => c.method === 'system.general.checkin')).toBe(false);
	});
	it('does not confirm when the settings do not read back as asked', async () => {
		const e = env({ readGeneral: async () => general });
		await expect(runWebAccess(writer, actor, portChange, state(), 'nas', e, timing)).rejects.toThrow(/did not read back right \(HTTPS port not as asked\)/);
		expect(server.calls.some((c) => c.method === 'system.general.checkin')).toBe(false);
		expect(e.hosts).toEqual(['nas.lan:8443', 'nas.lan']);
	});
	it('does not move the address when the new port does not answer', async () => {
		const e = env({ probe: async () => { throw new Error('refused'); } });
		await expect(runWebAccess(writer, actor, portChange, state(), 'nas', e, timing)).rejects.toThrow(/did not answer on the new HTTPS port/);
		expect(e.hosts).toEqual([]);
	});
	it('a change that keeps the port leaves the address alone', async () => {
		const e = env({ readGeneral: async () => ({ ...general, httpsRedirect: false }) });
		await runWebAccess(writer, actor, web({ httpsRedirect: false }) as Extract<SysInput, { action: 'web-access' }>, state(), 'nas', e, timing);
		expect(e.hosts).toEqual([]);
		expect(server.calls.at(-1)!.method).toBe('system.general.checkin');
	});
});

describe('allowlist', () => {
	it('reads on the read key; the changes on the write key only', () => {
		for (const m of ['system.general.config', 'system.general.timezone_choices', 'system.general.kbdmap_choices', 'system.general.ui_address_choices', 'system.general.ui_v6address_choices', 'system.ntpserver.query']) {
			expect(isReadMethod(m), m).toBe(true);
			expect(isWriteMethod(m), m).toBe(false);
		}
		for (const m of ['system.general.update', 'system.general.checkin', 'system.ntpserver.create', 'system.ntpserver.update', 'system.ntpserver.delete']) {
			expect(isWriteMethod(m), m).toBe(true);
			expect(isReadMethod(m), m).toBe(false);
		}
	});
	it('leaves the advanced settings, the interface restart and the rest unlisted', () => {
		for (const m of ['system.advanced.update', 'system.advanced.config', 'system.general.ui_restart', 'system.general.local_url', 'system.reboot', 'system.shutdown', 'service.control', 'service.reload']) {
			expect(isWriteMethod(m), m).toBe(false);
		}
	});
});

describe('NTP reachability message', () => {
	it('does not tell the person to tick a Force box that Remora never sends', async () => {
		const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
		const server = await FakeTrueNAS.start();
		server.apiKey = 'k';
		server.handlers.set('system.ntpserver.create', () => { throw new Error('[EINVAL] ntpserver_create.address: Server could not be reached. Check "Force" to continue regardless.'); });
		const conn = new TrueNASConnection({ url: server.url, apiKey: 'k', allowInsecureTransport: true, isMethodAllowed: isWriteMethod, allowlistName: 'write', logger: quiet });
		conn.start();
		await conn.waitUntilReady(2000);
		const w = new Writer({ client: conn, authConfigured: true });
		setAuditSink(() => {});
		await expect(runSimple(w, { id: 'a', name: 'K' }, { action: 'ntp-create', address: 'nope.example', burst: false, iburst: true, prefer: false, minpoll: 6, maxpoll: 10, nts: false, acceptNts: false }, state(), 'nas')).rejects.toThrow(/could not reach nope.example.*nothing was saved/);
		await conn.stop();
		await server.close();
		setAuditSink((l) => console.log(l));
	});
});
