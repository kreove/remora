import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { InputError } from './shares.ts';
import { parseSshSettingsInput, runSshSettings, sshSettingsBlocked, toInterfaces, toSshSettings, type SshFacts } from './ssh-settings.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import { sshChangeSet, sshCutsOff, sshPortProblem, sshWarnings } from '../ssh-settings.ts';

// What 27.0.0 answers for ssh.config, with the parts that must never leave (host keys, the options' text).
const raw = (over: Record<string, unknown> = {}) => ({
	id: 1,
	bindiface: [],
	tcpport: 22,
	password_login_groups: [],
	passwordauth: true,
	kerberosauth: false,
	tcpfwd: false,
	compression: false,
	sftp_log_level: '',
	sftp_log_facility: '',
	weak_ciphers: [],
	options: 'Banner /etc/issue-SECRET',
	privatekey: '-----BEGIN PRIVATE KEY-----abc',
	host_rsa_key: '-----BEGIN RSA PRIVATE KEY-----hunter2',
	host_ed25519_key: '-----BEGIN OPENSSH PRIVATE KEY-----xyz',
	host_key_pub: 'ssh-rsa AAAA',
	...over
});
const ssh = (over: Record<string, unknown> = {}) => toSshSettings(raw(over))!;
const facts = (over: Partial<SshFacts> = {}): SshFacts => ({ ssh: ssh(), interfaces: ['eth0', 'eth1'], state: 'RUNNING', ...over });

describe('shaping', () => {
	it('picks fields one by one: no host key and no options text reaches the page', () => {
		const s = toSshSettings(raw())!;
		expect(JSON.stringify(s)).not.toMatch(/PRIVATE|hunter2|SECRET|AAAA|privatekey|host_/);
		expect(s).toMatchObject({ tcpPort: 22, passwordAuth: true, hasExtraOptions: true });
		expect(toSshSettings(raw({ options: '  ' }))!.hasExtraOptions).toBe(false);
	});
	it('refuses an answer that is not a settings object', () => {
		expect(toSshSettings(null)).toBeNull();
		expect(toSshSettings({ tcpport: '22' })).toBeNull();
		expect(toInterfaces(null)).toBeNull();
		expect(toInterfaces({ eth1: 'eth1', eth0: 'eth0' })).toEqual(['eth0', 'eth1']);
	});
});

describe('rules', () => {
	it('ports: 1-65535, not another service\'s', () => {
		expect(sshPortProblem(22)).toBeNull();
		expect(sshPortProblem(2222)).toBeNull();
		expect(sshPortProblem(0)).toMatch(/1 to 65535/);
		expect(sshPortProblem(70000)).toMatch(/1 to 65535/);
		expect(sshPortProblem(445)).toMatch(/another service/);
	});
	it('a change set holds only what differs', () => {
		expect(sshChangeSet(ssh(), { tcpPort: 22, passwordAuth: false })).toEqual({ passwordAuth: false });
		expect(sshChangeSet(ssh({ bindiface: ['eth0'] }), { bindIfaces: ['eth0'] })).toEqual({});
	});
	it('the port, the interfaces and switching passwords off can cut access; the rest cannot', () => {
		expect(sshCutsOff({ tcpPort: 2222 })).toBe(true);
		expect(sshCutsOff({ bindIfaces: [] })).toBe(true);
		expect(sshCutsOff({ passwordAuth: false })).toBe(true);
		expect(sshCutsOff({ passwordAuth: true })).toBe(false);
		expect(sshCutsOff({ tcpForwarding: true, compression: true })).toBe(false);
	});
	it('warns what it means, including replication for the port', () => {
		expect(sshWarnings({ tcpPort: 2222 }, ssh()).join(' ')).toMatch(/replication/);
		expect(sshWarnings({ passwordAuth: false }, ssh()).join(' ')).toMatch(/public key/);
		expect(sshWarnings({ tcpForwarding: true }, ssh())[0]).toMatch(/tunnel/);
	});
});

describe('parsing', () => {
	it('refuses every key it does not know', () => {
		expect(() => parseSshSettingsInput({ changes: {}, x: 1 })).toThrow(InputError);
		for (const bad of ['options', 'kerberosAuth', 'weakCiphers', 'passwordLoginGroups', 'sftpLogLevel', 'hostKey', 'rootLogin', 'privatekey']) {
			expect(() => parseSshSettingsInput({ changes: { [bad]: true } }), bad).toThrow(InputError);
		}
	});
	it('checks the types', () => {
		expect(() => parseSshSettingsInput({ changes: { tcpPort: '22' } })).toThrow(/whole number/);
		expect(() => parseSshSettingsInput({ changes: { tcpPort: 22.5 } })).toThrow(/whole number/);
		expect(() => parseSshSettingsInput({ changes: { passwordAuth: 'no' } })).toThrow(/true or false/);
		expect(() => parseSshSettingsInput({ changes: { bindIfaces: [1] } })).toThrow(/list of text/);
		expect(parseSshSettingsInput({ changes: { bindIfaces: [' eth0 ', ''] } }).changes).toEqual({ bindIfaces: ['eth0'] });
	});
});

describe('what stops a change', () => {
	const inp = (changes: object, accept = true) => parseSshSettingsInput({ changes, acceptCutOff: accept });
	it('an unreadable part stops it', () => {
		expect(sshSettingsBlocked(inp({ compression: true }), facts({ ssh: null }))).toMatch(/could not be read/);
		expect(sshSettingsBlocked(inp({ compression: true }), facts({ interfaces: null }))).toMatch(/could not be read/);
		expect(sshSettingsBlocked(inp({ compression: true }), facts({ state: null }))).toMatch(/whether the SSH service is running/);
	});
	it('nothing to change, a bad port and an unknown interface are refused', () => {
		expect(sshSettingsBlocked(inp({ tcpPort: 22 }), facts())).toBe('Nothing to change.');
		expect(sshSettingsBlocked(inp({ tcpPort: 445 }), facts())).toMatch(/another service/);
		expect(sshSettingsBlocked(inp({ bindIfaces: ['eth9'] }), facts())).toMatch(/does not offer eth9/);
		expect(sshSettingsBlocked(inp({ bindIfaces: ['eth0'] }), facts())).toBeNull();
	});
	it('while it runs the cut-off tick is needed for the port, interfaces and passwords off; not for the rest or when stopped', () => {
		expect(sshSettingsBlocked(inp({ tcpPort: 2222 }, false), facts())).toMatch(/access over SSH may end/);
		expect(sshSettingsBlocked(inp({ passwordAuth: false }, false), facts())).toMatch(/access over SSH may end/);
		expect(sshSettingsBlocked(inp({ tcpPort: 2222 }, true), facts())).toBeNull();
		expect(sshSettingsBlocked(inp({ tcpForwarding: true }, false), facts())).toBeNull();
		expect(sshSettingsBlocked(inp({ passwordAuth: true }, false), facts({ ssh: ssh({ passwordauth: false }) }))).toBeNull();
		expect(sshSettingsBlocked(inp({ tcpPort: 2222 }, false), facts({ state: 'STOPPED' }))).toBeNull();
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
		server.handlers.set('ssh.update', () => ({}));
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

	it('ssh.update gets one object with only the fields that differ, in TrueNAS\'s names', async () => {
		await runSshSettings(writer, actor, parseSshSettingsInput({ changes: { tcpPort: 2222, bindIfaces: ['eth0'], passwordAuth: false, tcpForwarding: true, compression: true }, acceptCutOff: true }), facts());
		expect(server.calls.filter((c) => c.method.startsWith('ssh.')).map((c) => [c.method, c.params])).toEqual([
			['ssh.update', [{ tcpport: 2222, bindiface: ['eth0'], passwordauth: false, tcpfwd: true, compression: true }]]
		]);
	});
	it('can put the interfaces back to "every interface" (an empty list is sent)', async () => {
		await runSshSettings(writer, actor, parseSshSettingsInput({ changes: { bindIfaces: [] }, acceptCutOff: true }), facts({ ssh: ssh({ bindiface: ['eth0'] }) }));
		expect(server.calls.filter((c) => c.method === 'ssh.update').map((c) => c.params)).toEqual([[{ bindiface: [] }]]);
	});
	it('audits requested first and names fields only', async () => {
		await runSshSettings(writer, actor, parseSshSettingsInput({ changes: { tcpPort: 2222, compression: true }, acceptCutOff: true }), facts());
		const entries = audit.map((l) => JSON.parse(l.slice(8)) as { outcome: string; target?: string });
		expect(entries[0]!.outcome).toBe('requested');
		expect(audit.join('\n')).not.toMatch(/2222/);
		expect(entries.find((e) => e.target)!.target).toBe('change the SSH service settings (port, compression)');
	});
});

describe('the allowlist', () => {
	it('the config and the interface list are reads; ssh.update is the only write', () => {
		for (const m of ['ssh.config', 'ssh.bindiface_choices']) expect([m, isReadMethod(m), isWriteMethod(m)]).toEqual([m, true, false]);
		expect([isReadMethod('ssh.update'), isWriteMethod('ssh.update')]).toEqual([false, true]);
		for (const m of ['ssh.generate_host_key', 'ssh.host_key_regenerate', 'ssh.connection_choices']) expect([m, isWriteMethod(m)]).toEqual([m, false]);
	});
});
