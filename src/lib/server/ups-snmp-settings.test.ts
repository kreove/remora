import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { parseSnmpSettingsInput, runSnmpSettings, snmpSettingsBlocked, toSnmpSettings } from './snmp-settings.ts';
import { parseUpsSettingsInput, runUpsSettings, toUpsChoices, toUpsSettings, upsSettingsBlocked } from './ups-settings.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import type { SnmpSettings } from '../snmp-settings.ts';
import { upsChangeSet, upsShutsDownSooner, type UpsChoices, type UpsSettings } from '../ups-settings.ts';

// What 27.0.0 gave on file03 and file02 (2026-12-20): nothing configured; the read key sees the monitor password as "" and the SNMPv3 secrets as eight stars.
const upsRaw = (over: Record<string, unknown> = {}) => ({
	id: 1, powerdown: false, rmonitor: false, nocommwarntime: null, remoteport: 3493, shutdowntimer: 30, hostsync: 15, description: '', driver: '', extrausers: '', identifier: 'ups', mode: 'MASTER',
	monpwd: '', monuser: 'upsmon', options: '', optionsupsd: '', port: '', remotehost: '', shutdown: 'BATT', shutdowncmd: null, complete_identifier: 'ups@localhost:3493', ...over
});
const snmpRaw = (over: Record<string, unknown> = {}) => ({
	id: 1, location: '', contact: '', traps: false, v3: false, community: 'public', v3_username: '', v3_authtype: 'SHA', v3_password: '********', v3_privproto: null, v3_privpassphrase: '********', loglevel: 3, options: '', zilstat: false, ...over
});
const choices: UpsChoices = { drivers: { 'blazer_usb$625L': 'Blazer USB', 'usbhid-ups$Generic': 'HID' }, ports: ['/dev/ttyS0', '/dev/uhid', 'auto'] };
const ups = (over: Partial<UpsSettings> = {}): UpsSettings => ({ ...(toUpsSettings(upsRaw()) as UpsSettings), ...over });
const snmp = (over: Partial<SnmpSettings> = {}): SnmpSettings => ({ ...(toSnmpSettings(snmpRaw()) as SnmpSettings), ...over });
// a configured UPS (driver and port chosen), unlike the factory state in upsRaw
const upsFacts = (over: Partial<UpsSettings> = {}, state: string | null = 'STOPPED') => ({ ups: ups({ driver: 'usbhid-ups$Generic', port: 'auto', ...over }), choices, state });
const snmpFacts = (over: Partial<SnmpSettings> = {}, state: string | null = 'STOPPED') => ({ snmp: snmp(over), state });
const U = (body: Record<string, unknown>) => parseUpsSettingsInput(body);
const S = (body: Record<string, unknown>) => parseSnmpSettingsInput(body);

describe('UPS shaping', () => {
	it('reads the real answer and leaves the secrets and free text out', () => {
		expect(toUpsSettings(upsRaw())).toEqual({
			mode: 'MASTER', identifier: 'ups', description: '', driver: '', port: '', remoteHost: '', remotePort: 3493, shutdown: 'BATT', shutdownTimer: 30, powerdown: false, noCommWarnTime: null, hostSync: 15,
			remoteMonitor: false, monitorUser: 'upsmon', shutdownCmd: null, hasExtraOptions: false
		});
		const full = toUpsSettings(upsRaw({ monpwd: 'S3cret-pass', options: 'pollinterval=1', shutdowncmd: 'poweroff -f', nocommwarntime: 120 })) as UpsSettings;
		expect(JSON.stringify(full)).not.toContain('S3cret-pass');
		expect(JSON.stringify(full)).not.toContain('pollinterval');
		expect(full.hasExtraOptions).toBe(true);
		expect(full.shutdownCmd).toBe('poweroff -f');
		expect(full.noCommWarnTime).toBe(120);
	});
	it('gives nothing for an answer that is not settings', () => {
		expect(toUpsSettings(null)).toBeNull();
		expect(toUpsSettings(upsRaw({ mode: 'X' }))).toBeNull();
		expect(toUpsSettings(upsRaw({ shutdown: 'NOW' }))).toBeNull();
	});
	it('reads the choices: drivers as an object, ports as a list', () => {
		expect(toUpsChoices({ 'a$b': 'A B' }, ['auto'])).toEqual({ drivers: { 'a$b': 'A B' }, ports: ['auto'] });
		expect(toUpsChoices(null, ['auto'])).toBeNull();
		expect(toUpsChoices({}, 'auto')).toBeNull();
	});
});

describe('the factory state', () => {
	it('refuses every change until a driver and a port are chosen, then takes them', () => {
		const fresh = { ups: ups(), choices, state: 'STOPPED' };
		expect(upsSettingsBlocked(U({ changes: { powerdown: true } }), fresh)).toMatch(/until a driver and a port are chosen/);
		expect(upsSettingsBlocked(U({ changes: { driver: 'usbhid-ups$Generic' } }), fresh)).toMatch(/until a driver and a port are chosen/);
		expect(upsSettingsBlocked(U({ changes: { driver: 'usbhid-ups$Generic', port: 'auto', powerdown: true } }), fresh)).toBeNull();
	});
});

describe('UPS parsing', () => {
	it('refuses every other key, here and in the changes', () => {
		for (const extra of [{ shutdowncmd: 'x' }, { options: 'x' }, { optionsupsd: 'x' }, { extrausers: 'x' }, { monpwd: 'x' }]) expect(() => U({ changes: { powerdown: true }, ...extra })).toThrow();
		for (const k of ['shutdownCmd', 'options', 'optionsupsd', 'extrausers', 'monpwd', 'id']) expect(() => U({ changes: { [k]: 'x' } })).toThrow();
	});
	it('checks the types', () => {
		expect(() => U({ changes: { shutdownTimer: '30' } })).toThrow();
		expect(() => U({ changes: { shutdownTimer: 1.5 } })).toThrow();
		expect(() => U({ changes: { shutdown: 'NOW' } })).toThrow();
		expect(() => U({ changes: { mode: 'X' } })).toThrow();
		expect(() => U({ changes: { powerdown: 'yes' } })).toThrow();
		expect(() => U({ changes: {}, monitorPassword: 5 })).toThrow();
		expect(() => U({ changes: {}, acceptRestart: 'yes' })).toThrow();
		expect(U({ changes: { noCommWarnTime: null, description: ' x ' } }).changes).toEqual({ noCommWarnTime: null, description: 'x' });
	});
});

describe('upsSettingsBlocked', () => {
	it('stops when the settings, the choices or the state could not be read', () => {
		expect(upsSettingsBlocked(U({ changes: { powerdown: true } }), { ups: null, choices, state: 'STOPPED' })).toMatch(/could not be read/);
		expect(upsSettingsBlocked(U({ changes: { powerdown: true } }), { ups: ups(), choices: null, state: 'STOPPED' })).toMatch(/could not be read/);
		expect(upsSettingsBlocked(U({ changes: { powerdown: true } }), upsFacts({}, null))).toMatch(/whether the UPS service is running/);
	});
	it('refuses nothing to change, but a lone password is a change', () => {
		expect(upsSettingsBlocked(U({ changes: { powerdown: false } }), upsFacts())).toBe('Nothing to change.');
		expect(upsSettingsBlocked(U({ changes: {}, monitorPassword: 'a-good-password' }), upsFacts())).toBeNull();
	});
	it('checks the values against what TrueNAS offers', () => {
		expect(upsSettingsBlocked(U({ changes: { driver: 'nope$x' } }), upsFacts())).toMatch(/does not offer a driver/);
		expect(upsSettingsBlocked(U({ changes: { port: '/dev/nothing' } }), upsFacts())).toMatch(/does not offer a port/);
		expect(upsSettingsBlocked(U({ changes: { driver: 'blazer_usb$625L', port: '/dev/ttyS0' } }), upsFacts())).toBeNull();
		expect(upsSettingsBlocked(U({ changes: { driver: '', port: '' } }), upsFacts({ driver: 'usbhid-ups$Generic', port: 'auto' }))).toMatch(/does not offer a driver/);
		expect(upsSettingsBlocked(U({ changes: { shutdownTimer: 90000 } }), upsFacts())).toMatch(/0 to 86400/);
		expect(upsSettingsBlocked(U({ changes: { hostSync: -1 } }), upsFacts())).toMatch(/0 to 3600/);
		expect(upsSettingsBlocked(U({ changes: { noCommWarnTime: 0 } }), upsFacts())).toMatch(/1 to 86400/);
		expect(upsSettingsBlocked(U({ changes: { remotePort: 70000 } }), upsFacts())).toMatch(/1 to 65535/);
		expect(upsSettingsBlocked(U({ changes: { identifier: 'a b' } }), upsFacts())).toMatch(/identifier/);
		expect(upsSettingsBlocked(U({ changes: { monitorUser: 'a;b' } }), upsFacts())).toMatch(/monitor user/);
	});
	it('wants a remote host when the UPS is on another server', () => {
		expect(upsSettingsBlocked(U({ changes: { mode: 'SLAVE' }, acceptRestart: true }), upsFacts())).toMatch(/needs that server/);
		expect(upsSettingsBlocked(U({ changes: { mode: 'SLAVE', remoteHost: 'ups.example.com' } }), upsFacts())).toBeNull();
		expect(upsSettingsBlocked(U({ changes: { remoteHost: '-oProxyCommand=x' } }), upsFacts())).toMatch(/host name or an address/);
	});
	it('wants a new monitor password to open the UPS to the network, and a good one', () => {
		expect(upsSettingsBlocked(U({ changes: { remoteMonitor: true } }), upsFacts())).toMatch(/monitor password in the same change/);
		expect(upsSettingsBlocked(U({ changes: { remoteMonitor: true }, monitorPassword: 'fixmepass' }), upsFacts())).toMatch(/ships with/);
		expect(upsSettingsBlocked(U({ changes: { remoteMonitor: true }, monitorPassword: 'short' }), upsFacts())).toMatch(/8 to 64/);
		expect(upsSettingsBlocked(U({ changes: { remoteMonitor: true }, monitorPassword: 'has a space1' }), upsFacts())).toMatch(/spaces/);
		expect(upsSettingsBlocked(U({ changes: { remoteMonitor: true }, monitorPassword: 'a-good-password' }), upsFacts())).toBeNull();
		// turning it off, or an unrelated change while it is on, needs none
		expect(upsSettingsBlocked(U({ changes: { remoteMonitor: false } }), upsFacts({ remoteMonitor: true }))).toBeNull();
		expect(upsSettingsBlocked(U({ changes: { powerdown: true } }), upsFacts({ remoteMonitor: true }))).toBeNull();
	});
	it('wants the sooner tick when a shutdown gets more likely', () => {
		const cur = ups({ shutdown: 'LOWBATT', shutdownTimer: 60 });
		expect(upsShutsDownSooner(cur, { shutdown: 'BATT' })).toBe(true);
		expect(upsShutsDownSooner(ups({ shutdown: 'BATT', shutdownTimer: 60 }), { shutdownTimer: 30 })).toBe(true);
		expect(upsShutsDownSooner(ups({ shutdown: 'BATT', shutdownTimer: 60 }), { shutdownTimer: 120 })).toBe(false);
		expect(upsShutsDownSooner(cur, { shutdownTimer: 10 })).toBe(false); // the timer is ignored on LOWBATT
		expect(upsShutsDownSooner(ups({ shutdown: 'BATT' }), { shutdown: 'LOWBATT' })).toBe(false);
		expect(upsSettingsBlocked(U({ changes: { shutdown: 'BATT' } }), upsFacts({ shutdown: 'LOWBATT' }))).toMatch(/shut down sooner/);
		expect(upsSettingsBlocked(U({ changes: { shutdown: 'BATT' }, acceptEarlierShutdown: true }), upsFacts({ shutdown: 'LOWBATT' }))).toBeNull();
	});
	it('wants the restart tick for what is watched, only while the service runs', () => {
		for (const changes of [{ driver: 'blazer_usb$625L' }, { port: '/dev/ttyS0' }, { mode: 'SLAVE', remoteHost: 'h' }, { identifier: 'ups2' }, { monitorUser: 'mon2' }]) {
			expect(upsSettingsBlocked(U({ changes }), upsFacts({}, 'RUNNING'))).toMatch(/restarts/);
			expect(upsSettingsBlocked(U({ changes, acceptRestart: true }), upsFacts({}, 'RUNNING'))).toBeNull();
			expect(upsSettingsBlocked(U({ changes }), upsFacts({}, 'STOPPED'))).toBeNull();
		}
		expect(upsSettingsBlocked(U({ changes: { description: 'rack 1' } }), upsFacts({}, 'RUNNING'))).toBeNull();
		expect(upsSettingsBlocked(U({ changes: { powerdown: true } }), upsFacts({}, 'RUNNING'))).toBeNull();
	});
	it('sends only what differs', () => {
		expect(upsChangeSet(ups(), { powerdown: false, shutdownTimer: 45, noCommWarnTime: null })).toEqual({ shutdownTimer: 45 });
		expect(upsChangeSet(ups({ noCommWarnTime: 100 }), { noCommWarnTime: null })).toEqual({ noCommWarnTime: null });
	});
});

describe('SNMP shaping', () => {
	it('reads the real answer and leaves the secrets and free text out', () => {
		expect(toSnmpSettings(snmpRaw())).toEqual({ location: '', contact: '', traps: false, v3: false, v3Username: '', v3AuthType: 'SHA', v3PrivProto: null, logLevel: 3, zilstat: false, publicCommunity: true, hasExtraOptions: false });
		const s = toSnmpSettings(snmpRaw({ community: 'Sup3r-Secret', v3_password: 'realsecret', options: 'agentaddress 1.2.3.4' })) as SnmpSettings;
		expect(s.publicCommunity).toBe(false);
		expect(JSON.stringify(s)).not.toMatch(/Sup3r-Secret|realsecret|agentaddress/);
		expect(s.hasExtraOptions).toBe(true);
	});
	it('gives nothing for an answer that is not settings', () => {
		expect(toSnmpSettings(null)).toBeNull();
		expect(toSnmpSettings(snmpRaw({ traps: 'no' }))).toBeNull();
	});
});

describe('SNMP parsing and rules', () => {
	it('refuses every other key', () => {
		expect(() => S({ changes: {}, options: 'x' })).toThrow();
		expect(() => S({ changes: { options: 'x' } })).toThrow();
		expect(() => S({ changes: { community: 'abc' } })).toThrow(); // secrets are top level only
		expect(() => S({ changes: { v3: 'yes' } })).toThrow();
		expect(() => S({ changes: { logLevel: 'high' } })).toThrow();
		expect(() => S({ changes: { v3PrivProto: 'RC4' } })).toThrow();
		expect(() => S({ changes: { v3AuthType: 'SHA512' } })).toThrow();
		expect(() => S({ changes: {}, community: 5 })).toThrow();
	});
	it('refuses nothing to change', () => {
		expect(snmpSettingsBlocked(S({ changes: { traps: false } }), snmpFacts())).toBe('Nothing to change.');
		expect(snmpSettingsBlocked(S({ changes: {} }), { snmp: null, state: 'STOPPED' })).toMatch(/could not be read/);
	});
	it('checks the values', () => {
		expect(snmpSettingsBlocked(S({ changes: { logLevel: 9 } }), snmpFacts())).toMatch(/0 to 7/);
		expect(snmpSettingsBlocked(S({ changes: { contact: 'bad@@x' } }), snmpFacts())).toMatch(/contact/);
		expect(snmpSettingsBlocked(S({ changes: { contact: 'admin@example.com' } }), snmpFacts())).toBeNull();
		expect(snmpSettingsBlocked(S({ changes: { contact: 'Storage team' } }), snmpFacts())).toBeNull();
		expect(snmpSettingsBlocked(S({ changes: { location: 'x'.repeat(201) } }), snmpFacts())).toMatch(/location/);
		expect(snmpSettingsBlocked(S({ changes: {}, community: 'has#hash' }), snmpFacts())).toMatch(/community/);
		expect(snmpSettingsBlocked(S({ changes: {}, community: 'a/b' }), snmpFacts())).toMatch(/community/);
		expect(snmpSettingsBlocked(S({ changes: {}, community: 'Good-one 42!' }), snmpFacts())).toBeNull();
	});
	it('wants the tick for a community string anyone can guess', () => {
		expect(snmpSettingsBlocked(S({ changes: {}, community: 'public' }), snmpFacts())).toMatch(/anyone can guess/);
		expect(snmpSettingsBlocked(S({ changes: {}, community: 'Private' }), snmpFacts())).toMatch(/anyone can guess/);
		expect(snmpSettingsBlocked(S({ changes: {}, community: 'public', acceptPublicCommunity: true }), snmpFacts())).toBeNull();
	});
	it('needs a user, an authentication type and a password to switch SNMPv3 on', () => {
		expect(snmpSettingsBlocked(S({ changes: { v3: true } }), snmpFacts({ v3AuthType: '' }))).toMatch(/user name/);
		expect(snmpSettingsBlocked(S({ changes: { v3: true, v3Username: 'mon' } }), snmpFacts({ v3AuthType: '' }))).toMatch(/authentication type/);
		expect(snmpSettingsBlocked(S({ changes: { v3: true, v3Username: 'mon' } }), snmpFacts())).toMatch(/needs a password/);
		expect(snmpSettingsBlocked(S({ changes: { v3: true, v3Username: 'mon' }, v3Password: 'short' }), snmpFacts())).toMatch(/8 to 64/);
		expect(snmpSettingsBlocked(S({ changes: { v3: true, v3Username: 'mon' }, v3Password: 'a-long-password' }), snmpFacts())).toBeNull();
	});
	it('needs the privacy passphrase when a privacy protocol is chosen, and not for an unrelated change', () => {
		const on = { v3: true, v3Username: 'mon' };
		expect(snmpSettingsBlocked(S({ changes: { v3PrivProto: 'AES' } }), snmpFacts(on))).toMatch(/privacy passphrase/);
		expect(snmpSettingsBlocked(S({ changes: { v3PrivProto: 'AES' }, v3PrivPassphrase: 'another-long-one' }), snmpFacts(on))).toBeNull();
		expect(snmpSettingsBlocked(S({ changes: { traps: true } }), snmpFacts({ ...on, v3PrivProto: 'AES' }))).toBeNull();
		expect(snmpSettingsBlocked(S({ changes: { v3PrivProto: 'DES' } }), snmpFacts({ ...on, v3PrivProto: 'AES' }))).toMatch(/privacy passphrase/);
		expect(snmpSettingsBlocked(S({ changes: { v3PrivProto: null } }), snmpFacts({ ...on, v3PrivProto: 'AES' }))).toBeNull();
	});
});

describe('against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];
	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('ups.update', (p) => p[0]);
		server.handlers.set('snmp.update', (p) => p[0]);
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
	const actor = { id: 'oid-1', name: 'Kim' };
	const calls = (prefix: string) => server.calls.filter((c) => c.method.startsWith(prefix)).map((c) => [c.method, c.params]);
	const lines = () => audit.map((l) => JSON.parse(l.replace(/^\[audit\] /, '')));

	it('sends the UPS change as one object with only what differs, in TrueNAS\'s field names', async () => {
		await runUpsSettings(writer, actor, U({ changes: { shutdown: 'LOWBATT', shutdownTimer: 45, remoteMonitor: true, remoteHost: 'h', noCommWarnTime: 90, monitorUser: 'mon2', powerdown: false, driver: 'blazer_usb$625L' } }), upsFacts());
		expect(calls('ups.')).toEqual([['ups.update', [{ shutdown: 'LOWBATT', shutdowntimer: 45, rmonitor: true, remotehost: 'h', nocommwarntime: 90, monuser: 'mon2', driver: 'blazer_usb$625L' }]]]);
	});
	it('sends the monitor password, keeps it out of the audit line and scrubs it from an error', async () => {
		await runUpsSettings(writer, actor, U({ changes: { powerdown: true }, monitorPassword: 'Monitor-pass-1' }), upsFacts());
		expect(calls('ups.')).toEqual([['ups.update', [{ powerdown: true, monpwd: 'Monitor-pass-1' }]]]);
		const l = lines();
		expect(l.map((x) => x.outcome)).toEqual(['requested', 'ok']);
		expect(l[0].target).toBe('change the UPS service settings (power down the UPS, monitor password)');
		expect(audit.join('\n')).not.toContain('Monitor-pass-1');
		server.handlers.set('ups.update', () => {
			throw new Error('[EINVAL] monpwd Monitor-pass-1 is bad');
		});
		await expect(runUpsSettings(writer, actor, U({ changes: {}, monitorPassword: 'Monitor-pass-1' }), upsFacts())).rejects.not.toThrow(/Monitor-pass-1/);
		expect(audit.join('\n')).not.toContain('Monitor-pass-1');
	});
	it('sends the SNMP change as one object, secrets only when given', async () => {
		await runSnmpSettings(writer, actor, S({ changes: { location: 'Rack 4', v3: true, v3Username: 'mon', v3AuthType: 'SHA', v3PrivProto: 'AES', logLevel: 5, traps: true }, community: 'Community-1', v3Password: 'V3-password-1', v3PrivPassphrase: 'Priv-phrase-1' }), snmpFacts());
		expect(calls('snmp.')).toEqual([['snmp.update', [{ location: 'Rack 4', traps: true, v3: true, v3_username: 'mon', v3_privproto: 'AES', loglevel: 5, community: 'Community-1', v3_password: 'V3-password-1', v3_privpassphrase: 'Priv-phrase-1' }]]]);
		const l = lines();
		expect(l[0].target).toBe('change the SNMP service settings (location, SNMPv3 user, traps, SNMPv3, SNMPv3 privacy, log level, community string, SNMPv3 password, SNMPv3 privacy passphrase)');
		const all = audit.join('\n');
		for (const secret of ['Community-1', 'V3-password-1', 'Priv-phrase-1']) expect(all).not.toContain(secret);
	});
	it('sends nothing but what differs for SNMP', async () => {
		await runSnmpSettings(writer, actor, S({ changes: { traps: false, location: 'x' } }), snmpFacts());
		expect(calls('snmp.')).toEqual([['snmp.update', [{ location: 'x' }]]]);
	});
});

describe('the allowlist', () => {
	it('lists the two updates as writes and the four reads as reads, and nothing near them', () => {
		for (const m of ['ups.update', 'snmp.update']) expect(isWriteMethod(m)).toBe(true);
		for (const m of ['ups.config', 'ups.driver_choices', 'ups.port_choices', 'snmp.config']) {
			expect(isReadMethod(m)).toBe(true);
			expect(isWriteMethod(m)).toBe(false);
		}
		for (const m of ['ups.get_instance', 'snmp.get_instance', 'service.control']) expect(isWriteMethod(m)).toBe(false);
	});
});
