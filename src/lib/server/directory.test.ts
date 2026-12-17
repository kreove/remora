import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accountProblem, directoryNotes, domainProblem, hostnameProblem, suggestHostname, type DirectoryInfo } from '../directory.ts';
import { setAuditSink } from './audit.ts';
import { toDirectory } from './directory.ts';
import { directoryBlocked, parseDirectoryInput, runDirectory, type DirectoryInput } from './directory-writes.ts';
import { InputError } from './shares.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const PASSWORD = 'S3cret-Pa55word!';
const login = { username: 'Administrator', password: PASSWORD };

const unbound: DirectoryInfo = { type: null, status: null, statusMessage: null, domain: null, hostname: null, realm: null, credentialType: null, dnsUpdates: null, accountCache: null, site: null, computerAccountOu: null };
const joined: DirectoryInfo = { ...unbound, type: 'ACTIVEDIRECTORY', status: 'HEALTHY', domain: 'ad.doman.dk', hostname: 'file03', realm: 'AD.DOMAN.DK', credentialType: 'KERBEROS_PRINCIPAL', dnsUpdates: true, accountCache: true };
const join = (over: Partial<Extract<DirectoryInput, { action: 'directory-join' }>> = {}): DirectoryInput => ({ action: 'directory-join', domain: 'ad.doman.dk', hostname: 'file02', ou: '', confirm: 'ad.doman.dk', accept: true, login, ...over });
const leave = (over: Partial<Extract<DirectoryInput, { action: 'directory-leave' }>> = {}): DirectoryInput => ({ action: 'directory-leave', confirm: 'ad.doman.dk', accept: true, login, ...over });

describe('name rules', () => {
	it('accepts a NetBIOS-style host name and refuses the rest', () => {
		expect(hostnameProblem('file02')).toBeNull();
		expect(hostnameProblem('nas-1')).toBeNull();
		expect(hostnameProblem('')).toMatch(/Give/);
		expect(hostnameProblem('a'.repeat(16))).toMatch(/15/);
		expect(hostnameProblem('file_02')).toMatch(/letters, digits and hyphens/);
		expect(hostnameProblem('f02.ad.dk')).toMatch(/letters, digits and hyphens/);
		expect(hostnameProblem('-nas')).toMatch(/hyphen/);
		expect(hostnameProblem('12345')).toMatch(/digits/);
	});

	it('wants a full DNS domain name, never an address', () => {
		expect(domainProblem('ad.doman.dk')).toBeNull();
		expect(domainProblem('corp.example.com')).toBeNull();
		expect(domainProblem('')).toMatch(/Give/);
		expect(domainProblem('doman')).toMatch(/full DNS name/);
		expect(domainProblem('10.2.110.5')).toMatch(/not an address/);
		expect(domainProblem('ad..dk')).toMatch(/letters/);
		expect(domainProblem('ad.doman.dk/x')).toMatch(/letters/);
		expect(domainProblem('-ad.dk')).toMatch(/letters/);
	});

	it('suggests the first label of the server name when it fits', () => {
		expect(suggestHostname('file02.ad.doman.dk')).toBe('file02');
		expect(suggestHostname('a_very_long_host_name_indeed')).toBe('averylonghostna');
		expect(suggestHostname('123')).toBeNull();
		expect(suggestHostname(null)).toBeNull();
	});

	it('asks for an account and a password', () => {
		expect(accountProblem('Administrator', 'x')).toBeNull();
		expect(accountProblem('', 'x')).toMatch(/user name/);
		expect(accountProblem('a\nb', 'x')).toMatch(/user name/);
		expect(accountProblem('admin', '')).toMatch(/password/);
	});
});

describe('toDirectory', () => {
	it('takes the state and the settings and only the kind of the credential', () => {
		const info = toDirectory(
			{ type: 'ACTIVEDIRECTORY', status: 'HEALTHY', status_msg: null },
			{ service_type: 'ACTIVEDIRECTORY', credential: { credential_type: 'KERBEROS_USER', username: 'admin', password: PASSWORD }, enable: true, enable_dns_updates: true, enable_account_cache: false, kerberos_realm: 'AD.DOMAN.DK', configuration: { hostname: 'file03', domain: 'AD.DOMAN.DK', site: 'Default', computer_account_ou: 'OU=nas', idmap: { builtin: {} } } }
		);
		expect(info).toEqual({ type: 'ACTIVEDIRECTORY', status: 'HEALTHY', statusMessage: null, domain: 'AD.DOMAN.DK', hostname: 'file03', realm: 'AD.DOMAN.DK', credentialType: 'KERBEROS_USER', dnsUpdates: true, accountCache: false, site: 'Default', computerAccountOu: 'OU=nas' });
		expect(JSON.stringify(info)).not.toContain(PASSWORD);
		expect(JSON.stringify(info)).not.toContain('admin"');
	});

	it('lets no bind secret of an LDAP binding out, and knows nothing is bound when disabled', () => {
		const ldap = toDirectory({ type: 'LDAP', status: 'FAULTED', status_msg: 'cannot bind' }, { service_type: 'LDAP', credential: { credential_type: 'LDAP_PLAIN', binddn: 'cn=x', bindpw: PASSWORD }, configuration: { server_urls: ['ldap://x'], basedn: 'dc=x' } });
		expect(ldap).toMatchObject({ type: 'LDAP', status: 'FAULTED', statusMessage: 'cannot bind', domain: null, credentialType: 'LDAP_PLAIN' });
		expect(JSON.stringify(ldap)).not.toContain(PASSWORD);
		expect(toDirectory({ type: null, status: null, status_msg: null }, { service_type: null, credential: null, enable: false, configuration: null })).toEqual({ ...unbound });
		expect(toDirectory(null, null)).toEqual(unbound);
		expect(toDirectory({ type: 'NOPE', status: 'WEIRD' }, {}).type).toBeNull();
	});

	it('notes a faulted service, another kind of binding and a switched-off account cache', () => {
		expect(directoryNotes(joined)).toEqual([]);
		expect(directoryNotes({ ...joined, status: 'FAULTED', statusMessage: 'KDC unreachable' })[0]).toMatchObject({ level: 'bad', text: expect.stringContaining('KDC unreachable') });
		expect(directoryNotes({ ...joined, type: 'LDAP' }).some((n) => /only joins and leaves Active Directory/.test(n.text))).toBe(true);
		expect(directoryNotes({ ...joined, accountCache: false }).some((n) => /account cache is off/.test(n.text))).toBe(true);
	});
});

describe('parseDirectoryInput', () => {
	const cred = { username: ' Administrator ', password: PASSWORD };
	it('takes a join with its fields and a leave without a domain', () => {
		expect(parseDirectoryInput({ action: 'directory-join', domain: ' AD.Doman.DK ', hostname: ' file02 ', confirm: ' ad.doman.dk ', accept: true, credential: cred })).toEqual({ action: 'directory-join', domain: 'ad.doman.dk', hostname: 'file02', ou: '', confirm: 'ad.doman.dk', accept: true, login });
	});

	it('takes an OU path with a join, trims it, and refuses one that is not text', () => {
		const cred = { username: 'Administrator', password: PASSWORD };
		expect(parseDirectoryInput({ action: 'directory-join', domain: 'ad.doman.dk', hostname: 'file02', ou: ' Servers/Storage ', credential: cred })).toMatchObject({ ou: 'Servers/Storage' });
		expect(() => parseDirectoryInput({ action: 'directory-join', domain: 'ad.doman.dk', hostname: 'file02', ou: 5, credential: cred })).toThrow(/OU must be text/);
		expect(() => parseDirectoryInput({ action: 'directory-leave', ou: 'x', credential: cred })).toThrow(/Not accepted here/);
		expect(parseDirectoryInput({ action: 'directory-leave', confirm: 'ad.doman.dk', accept: true, credential: cred })).toEqual(leave());
	});

	it('refuses every other key, in the body and in the credential, and a missing login', () => {
		for (const extra of ['service_type', 'kerberos_realm', 'idmap', 'enable_dns_updates', 'credential_type', 'force', 'configuration']) {
			expect(() => parseDirectoryInput({ action: 'directory-join', domain: 'a.b', hostname: 'x', credential: cred, [extra]: 'x' }), extra).toThrow(/Not accepted here/);
		}
		expect(() => parseDirectoryInput({ action: 'directory-leave', domain: 'a.b', credential: cred })).toThrow(/Not accepted here: domain/);
		expect(() => parseDirectoryInput({ action: 'directory-leave', hostname: 'x', credential: cred })).toThrow(/Not accepted here: hostname/);
		expect(() => parseDirectoryInput({ action: 'directory-leave', credential: { ...cred, principal: 'x' } })).toThrow(/Not accepted here: principal/);
		expect(() => parseDirectoryInput({ action: 'directory-leave', credential: { username: 'x' } })).toThrow(/password/);
		expect(() => parseDirectoryInput({ action: 'directory-leave' })).toThrow(/user name/);
		expect(() => parseDirectoryInput({ action: 'directory-update', credential: cred })).toThrow(/Pick join or leave/);
		expect(() => parseDirectoryInput(null)).toThrow(InputError);
	});

	it('never puts the password in an error', () => {
		try {
			parseDirectoryInput({ action: 'directory-join', credential: { username: '', password: PASSWORD } });
		} catch (e) {
			expect((e as Error).message).not.toContain(PASSWORD);
		}
	});
});

describe('directoryBlocked', () => {
	it('stops when TrueNAS could not be read or is busy', () => {
		expect(directoryBlocked(join(), null)).toMatch(/did not say/);
		expect(directoryBlocked(join(), { ...unbound, status: 'JOINING' })).toMatch(/joining right now/);
		expect(directoryBlocked(leave(), { ...joined, status: 'LEAVING' })).toMatch(/leaving right now/);
	});

	it('lets a server that is bound to nothing join, with the domain typed and the tick', () => {
		expect(directoryBlocked(join(), unbound)).toBeNull();
		expect(directoryBlocked(join(), { ...unbound, status: 'DISABLED' })).toBeNull();
		expect(directoryBlocked(join({ confirm: 'AD.DOMAN.DK' }), unbound)).toBeNull();
		expect(directoryBlocked(join({ confirm: 'other.dk' }), unbound)).toMatch(/Type the domain name \(ad.doman.dk\)/);
		expect(directoryBlocked(join({ accept: false }), unbound)).toMatch(/computer account and DNS records/);
		expect(directoryBlocked(join({ hostname: 'file_02' }), unbound)).toMatch(/hyphens/);
		expect(directoryBlocked(join({ domain: 'doman', confirm: 'doman' }), unbound)).toMatch(/full DNS name/);
	});

	it('refuses an OU path TrueNAS or the directory could not take', () => {
		expect(directoryBlocked(join({ ou: 'Servers/Storage' }), unbound)).toBeNull();
		expect(directoryBlocked(join({ ou: 'Servers//Storage' }), unbound)).toMatch(/OU name/);
		expect(directoryBlocked(join({ ou: 'A,B' }), unbound)).toMatch(/OU name/);
		expect(directoryBlocked(join({ ou: 'a/'.repeat(11) + 'b' }), unbound)).toMatch(/levels/);
	});

	it('refuses a join while already bound, whatever the kind', () => {
		expect(directoryBlocked(join(), joined)).toMatch(/already bound to Active Directory \(ad.doman.dk\). Leave it first/);
		expect(directoryBlocked(join(), { ...unbound, type: 'LDAP', status: 'HEALTHY' })).toMatch(/already bound to LDAP/);
	});

	it('lets an Active Directory binding be left with its own domain typed and the tick, never another kind', () => {
		expect(directoryBlocked(leave(), joined)).toBeNull();
		expect(directoryBlocked(leave(), { ...joined, status: 'FAULTED' })).toBeNull();
		expect(directoryBlocked(leave({ confirm: 'x.dk' }), joined)).toMatch(/Type the domain name \(ad.doman.dk\)/);
		expect(directoryBlocked(leave({ accept: false }), joined)).toMatch(/lose access/);
		expect(directoryBlocked(leave(), unbound)).toMatch(/nothing to leave/);
		expect(directoryBlocked(leave(), { ...joined, type: 'IPA' })).toMatch(/only leaves an Active Directory domain/);
		expect(directoryBlocked(leave(), { ...joined, domain: null })).toMatch(/did not say which domain/);
	});
});

describe('the allowlist', () => {
	it('reads state with the read key and changes it only by the two named jobs', () => {
		for (const m of ['directoryservices.status', 'directoryservices.config']) {
			expect(isReadMethod(m), m).toBe(true);
			expect(isWriteMethod(m), m).toBe(false);
		}
		for (const m of ['directoryservices.update', 'directoryservices.leave']) {
			expect(isWriteMethod(m), m).toBe(true);
			expect(isReadMethod(m), m).toBe(false);
		}
		for (const m of ['directoryservices.sync_keytab', 'directoryservices.cache_refresh', 'kerberos.update', 'kerberos.keytab.create', 'kerberos.realm.create', 'idmap.create', 'idmap.update']) expect(isWriteMethod(m), m).toBe(false);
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
		server.handlers.set('directoryservices.update', () => 41);
		server.handlers.set('directoryservices.leave', () => 42);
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

	it('joins with a Kerberos user, the host name and the domain and nothing else, and keeps the password out of the audit log', async () => {
		await runDirectory(writer, actor, join(), unbound, async () => ({ state: 'SUCCESS', error: null, result: null }));
		const call = server.calls.at(-1)!;
		expect(call.method).toBe('directoryservices.update');
		expect(call.params).toEqual([{ service_type: 'ACTIVEDIRECTORY', credential: { credential_type: 'KERBEROS_USER', username: 'Administrator', password: PASSWORD }, enable: true, configuration: { service_type: 'ACTIVEDIRECTORY', hostname: 'file02', domain: 'ad.doman.dk' } }]);
		expect(audit.join('\n')).not.toContain(PASSWORD);
		expect(audit[0]).toContain('"outcome":"requested"');
		expect(audit[0]).toContain('join Active Directory domain ad.doman.dk as file02 (as Administrator)');
	});

	it('puts the computer account in the chosen OU, and names it in the audit target', async () => {
		await runDirectory(writer, actor, join({ ou: 'Servers/Storage' }), unbound, async () => ({ state: 'SUCCESS', error: null, result: null }));
		expect(server.calls.at(-1)!.params).toEqual([{ service_type: 'ACTIVEDIRECTORY', credential: { credential_type: 'KERBEROS_USER', username: 'Administrator', password: PASSWORD }, enable: true, configuration: { service_type: 'ACTIVEDIRECTORY', hostname: 'file02', domain: 'ad.doman.dk', computer_account_ou: 'Servers/Storage' } }]);
		expect(audit[0]).toContain('join Active Directory domain ad.doman.dk as file02 in OU Servers/Storage (as Administrator)');
		expect(audit.join('\n')).not.toContain(PASSWORD);
	});

	it('leaves with the login only', async () => {
		await runDirectory(writer, actor, leave(), joined, async () => ({ state: 'SUCCESS', error: null, result: null }));
		expect(server.calls.at(-1)).toEqual({ method: 'directoryservices.leave', params: [{ credential: { credential_type: 'KERBEROS_USER', username: 'Administrator', password: PASSWORD } }] });
		expect(audit.join('\n')).not.toContain(PASSWORD);
		expect(audit[0]).toContain('leave Active Directory domain ad.doman.dk (as Administrator)');
	});

	it('turns a failed job into a refusal with TrueNAS\'s reason, scrubbed of the password', async () => {
		const failing = async () => ({ state: 'FAILED', error: `Kerberos: preauth failed for ${PASSWORD}`, result: null });
		const err = await runDirectory(writer, actor, join(), unbound, failing).catch((e) => e);
		expect(err).toBeInstanceOf(InputError);
		expect(err.message).toMatch(/preauth failed/);
		expect(err.message).not.toContain(PASSWORD);
	});
});
