import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { InputError } from './shares.ts';
import {
	parseShareSettingsInput,
	runShareSettings,
	shareSettingsBlocked,
	toAddresses,
	toNfsSettings,
	toSmbSettings,
	type ShareFacts
} from './share-settings.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import { netbiosProblem, nfsPortProblems, nfsWarnings, smbChangeSet, smbWarnings, type NfsSettings, type SmbSettings } from '../share-settings.ts';

// The shapes 27.0.0 answers (field names read from the box's own docs), with the parts Remora must never pass on.
const smbRaw = (over: Record<string, unknown> = {}) => ({
	id: 1,
	netbiosname: 'FILE02',
	netbiosalias: [],
	workgroup: 'WORKGROUP',
	description: 'TrueNAS Server',
	unixcharset: 'UTF-8',
	syslog: false,
	aapl_extensions: false,
	localmaster: true,
	guest: 'nobody',
	filemask: 'DEFAULT',
	dirmask: 'DEFAULT',
	ntlmv1_auth: false,
	multichannel: false,
	encryption: 'DEFAULT',
	minimum_protocol: 'SMB2',
	bindip: [],
	server_sid: 'S-1-5-21-1-2-3',
	smb_options: 'secret=hunter2',
	debug: false,
	admin_group: null,
	...over
});
const nfsRaw = (over: Record<string, unknown> = {}) => ({
	id: 1,
	servers: 4,
	allow_nonroot: false,
	protocols: ['NFSV3', 'NFSV4'],
	v4_krb: false,
	v4_domain: '',
	bindip: [],
	mountd_port: null,
	rpcstatd_port: null,
	rpclockd_port: null,
	mountd_log: false,
	statd_lockd_log: false,
	v4_krb_enabled: false,
	userd_manage_gids: false,
	keytab_has_nfs_spn: false,
	managed_nfsd: true,
	rdma: false,
	...over
});
const smb = (over: Record<string, unknown> = {}): SmbSettings => toSmbSettings(smbRaw(over))!;
const nfs = (over: Record<string, unknown> = {}): NfsSettings => toNfsSettings(nfsRaw(over))!;
const addrs = ['10.0.0.5', '10.2.102.92'];
const facts = (over: Partial<ShareFacts> = {}): ShareFacts => ({
	smb: smb(),
	nfs: nfs(),
	smbAddresses: addrs,
	nfsAddresses: addrs,
	smbService: { state: 'RUNNING', enabled: true },
	nfsService: { state: 'RUNNING', enabled: true },
	directoryBound: false,
	...over
});

describe('shaping', () => {
	it('picks fields one by one: nothing like smb_options or the SID reaches the page', () => {
		const s = toSmbSettings(smbRaw())!;
		expect(JSON.stringify(s)).not.toMatch(/hunter2|S-1-5|smb_options|server_sid/);
		expect(s).toMatchObject({ netbiosname: 'FILE02', workgroup: 'WORKGROUP', minimumProtocol: 'SMB2', encryption: 'DEFAULT', multichannel: false, ntlmv1: false });
	});
	it('refuses an answer that is not a settings object, so a change is never decided on it', () => {
		expect(toSmbSettings(null)).toBeNull();
		expect(toSmbSettings({ netbiosname: 'x' })).toBeNull();
		expect(toNfsSettings({})).toBeNull();
		expect(toAddresses(null)).toBeNull();
		expect(toAddresses({ '10.0.0.5': '10.0.0.5', '0.0.0.0': '0.0.0.0' })).toEqual(['0.0.0.0', '10.0.0.5']);
	});
	it('reads the NFS ports as null when TrueNAS picks them', () => {
		expect(nfs()).toMatchObject({ mountdPort: null, protocols: ['NFSV3', 'NFSV4'] });
		expect(nfs({ mountd_port: 618 }).mountdPort).toBe(618);
	});
});

describe('the rules', () => {
	it('NetBIOS names: at most 15 characters, letters, digits and . _ -', () => {
		expect(netbiosProblem('FILE02', 'The NetBIOS name')).toBeNull();
		expect(netbiosProblem('', 'The workgroup')).toMatch(/empty/);
		expect(netbiosProblem('A'.repeat(16), 'The NetBIOS name')).toMatch(/15/);
		expect(netbiosProblem('bad name', 'The NetBIOS name')).toMatch(/letters/);
		expect(netbiosProblem('-x', 'The NetBIOS name')).toMatch(/starting/);
	});
	it('NFS ports: valid, not another service\'s, different from each other', () => {
		expect(nfsPortProblems({ mountdPort: null, rpcstatdPort: null, rpclockdPort: null })).toEqual([]);
		expect(nfsPortProblems({ mountdPort: 618, rpcstatdPort: 619, rpclockdPort: 620 })).toEqual([]);
		expect(nfsPortProblems({ mountdPort: 0, rpcstatdPort: null, rpclockdPort: null })[0]).toMatch(/1 to 65535/);
		expect(nfsPortProblems({ mountdPort: 445, rpcstatdPort: null, rpclockdPort: null })[0]).toMatch(/another service/);
		expect(nfsPortProblems({ mountdPort: 618, rpcstatdPort: 618, rpclockdPort: null })[0]).toMatch(/own port/);
	});
	it('a change set holds only what differs', () => {
		expect(smbChangeSet(smb(), { workgroup: 'WORKGROUP', multichannel: true })).toEqual({ multichannel: true });
		expect(smbChangeSet(smb({ bindip: ['10.0.0.5'] }), { bindip: ['10.0.0.5'] })).toEqual({});
	});
	it('warns about what a change does to clients', () => {
		expect(smbWarnings({ minimumProtocol: 'SMB1' })[0]).toMatch(/insecure/);
		expect(smbWarnings({ minimumProtocol: 'SMB3' })[0]).toMatch(/SMB 2/);
		expect(smbWarnings({ encryption: 'REQUIRED' })[0]).toMatch(/cannot encrypt/);
		expect(nfsWarnings({ protocols: ['NFSV4'] }, nfs()).join(' ')).toMatch(/NFS 3 stops being offered/);
		expect(nfsWarnings({ mountdPort: 618 }, nfs()).join(' ')).toMatch(/firewall/);
	});
});

describe('parsing', () => {
	it('refuses every key it does not know, in the body and in the changes', () => {
		expect(() => parseShareSettingsInput({ action: 'smb-update', changes: {}, x: 1 })).toThrow(InputError);
		for (const bad of ['ntlmv1_auth', 'ntlmv1', 'smb_options', 'smbOptions', 'adminGroup', 'guest', 'filemask', 'debug', 'netbiosalias', 'unixcharset']) {
			expect(() => parseShareSettingsInput({ action: 'smb-update', changes: { [bad]: true } }), bad).toThrow(InputError);
		}
		for (const bad of ['servers', 'allowNonroot', 'v4Krb', 'v4Domain', 'rdma', 'mountdLog']) {
			expect(() => parseShareSettingsInput({ action: 'nfs-update', changes: { [bad]: true } }), bad).toThrow(InputError);
		}
		expect(() => parseShareSettingsInput({ action: 'smb-update', changes: {}, confirm: 'nfs' })).toThrow(/Not accepted/);
		expect(() => parseShareSettingsInput({ action: 'nfs-update', changes: {}, acceptInsecure: true })).toThrow(/Not accepted/);
		expect(() => parseShareSettingsInput({ action: 'nope' })).toThrow(/Pick what to change/);
	});
	it('checks the types and the choices', () => {
		expect(() => parseShareSettingsInput({ action: 'smb-update', changes: { minimumProtocol: 'SMB9' } })).toThrow(/Pick/);
		expect(() => parseShareSettingsInput({ action: 'smb-update', changes: { encryption: 'x' } })).toThrow(/Pick/);
		expect(() => parseShareSettingsInput({ action: 'smb-update', changes: { multichannel: 'yes' } })).toThrow(/true or false/);
		expect(() => parseShareSettingsInput({ action: 'nfs-update', changes: { protocols: ['NFSV9'] } })).toThrow(/Pick/);
		expect(() => parseShareSettingsInput({ action: 'nfs-update', changes: { mountdPort: '618' } })).toThrow(/whole number/);
		expect(parseShareSettingsInput({ action: 'nfs-update', changes: { mountdPort: null, bindip: [' 10.0.0.5 '] } })).toMatchObject({ changes: { mountdPort: null, bindip: ['10.0.0.5'] } });
	});
});

describe('what stops a change', () => {
	const smbIn = (changes: object, more: object = {}) => parseShareSettingsInput({ action: 'smb-update', changes, acceptDisconnect: true, ...more });
	const nfsIn = (changes: object, more: object = {}) => parseShareSettingsInput({ action: 'nfs-update', changes, acceptRestart: true, confirm: 'nfs', ...more });

	it('an unreadable part stops it, never "fine"', () => {
		expect(shareSettingsBlocked(smbIn({ multichannel: true }), facts({ smb: null }))).toMatch(/could not be read/);
		expect(shareSettingsBlocked(smbIn({ multichannel: true }), facts({ smbAddresses: null }))).toMatch(/could not be read/);
		expect(shareSettingsBlocked(nfsIn({ mountdPort: 618 }), facts({ nfs: null }))).toMatch(/could not be read/);
		expect(shareSettingsBlocked(nfsIn({ mountdPort: 618 }), facts({ nfsService: { state: null, enabled: null } }))).toMatch(/whether the NFS service is running/);
	});
	it('nothing to change is refused', () => {
		expect(shareSettingsBlocked(smbIn({ workgroup: 'WORKGROUP' }), facts())).toBe('Nothing to change.');
		expect(shareSettingsBlocked(nfsIn({ protocols: ['NFSV4', 'NFSV3'] }), facts())).toBe('Nothing to change.');
	});
	it('SMB: a name needs a server that is not bound to a directory (and one Remora could read)', () => {
		expect(shareSettingsBlocked(smbIn({ netbiosname: 'NAS2' }), facts())).toBeNull();
		expect(shareSettingsBlocked(smbIn({ netbiosname: 'NAS2' }), facts({ directoryBound: true }))).toMatch(/bound to a directory/);
		expect(shareSettingsBlocked(smbIn({ workgroup: 'LAB' }), facts({ directoryBound: null }))).toMatch(/could not tell/);
		expect(shareSettingsBlocked(smbIn({ multichannel: true }), facts({ directoryBound: true }))).toBeNull();
		expect(shareSettingsBlocked(smbIn({ netbiosname: 'bad name' }), facts())).toMatch(/NetBIOS/);
	});
	it('SMB: listen addresses only from the list TrueNAS offers', () => {
		expect(shareSettingsBlocked(smbIn({ bindip: ['10.0.0.5'] }), facts())).toBeNull();
		expect(shareSettingsBlocked(smbIn({ bindip: ['1.2.3.4'] }), facts())).toMatch(/does not offer 1\.2\.3\.4/);
	});
	it('SMB 1 needs the tick; open connections need the tick while it runs, not when it is stopped, and a description never does', () => {
		expect(shareSettingsBlocked(smbIn({ minimumProtocol: 'SMB1' }), facts())).toMatch(/SMB 1 is insecure/);
		expect(shareSettingsBlocked(smbIn({ minimumProtocol: 'SMB1' }, { acceptInsecure: true }), facts())).toBeNull();
		expect(shareSettingsBlocked(smbIn({ multichannel: true }, { acceptDisconnect: false }), facts())).toMatch(/connections open now/);
		expect(shareSettingsBlocked(smbIn({ multichannel: true }, { acceptDisconnect: false }), facts({ smbService: { state: 'STOPPED', enabled: true } }))).toBeNull();
		expect(shareSettingsBlocked(smbIn({ description: 'x' }, { acceptDisconnect: false }), facts())).toBeNull();
	});
	it('NFS: while it runs, the restart tick and the typed name are needed; stopped, they are not', () => {
		expect(shareSettingsBlocked(nfsIn({ mountdPort: 618 }, { acceptRestart: false }), facts())).toMatch(/restarts/);
		expect(shareSettingsBlocked(nfsIn({ mountdPort: 618 }, { confirm: '' }), facts())).toMatch(/Type the service's name/);
		expect(shareSettingsBlocked(nfsIn({ mountdPort: 618 }), facts())).toBeNull();
		expect(shareSettingsBlocked(nfsIn({ mountdPort: 618 }, { acceptRestart: false, confirm: '' }), facts({ nfsService: { state: 'STOPPED', enabled: false } }))).toBeNull();
	});
	it('NFS: at least one version, valid ports (counting the ones already set), addresses from the list', () => {
		expect(shareSettingsBlocked(nfsIn({ protocols: [] }), facts())).toMatch(/at least one/);
		expect(shareSettingsBlocked(nfsIn({ mountdPort: 22 }), facts())).toMatch(/another service/);
		expect(shareSettingsBlocked(nfsIn({ mountdPort: 618 }), facts({ nfs: nfs({ rpcstatd_port: 618 }) }))).toMatch(/own port/);
		expect(shareSettingsBlocked(nfsIn({ bindip: ['9.9.9.9'] }), facts())).toMatch(/does not offer/);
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
		server.handlers.set('smb.update', () => ({}));
		server.handlers.set('nfs.update', () => ({}));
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
	const calls = () => server.calls.filter((c) => /^(smb|nfs)\./.test(c.method)).map((c) => [c.method, c.params]);

	it('smb.update gets one object with only the fields that differ, in TrueNAS\'s names', async () => {
		const input = parseShareSettingsInput({ action: 'smb-update', changes: { workgroup: 'WORKGROUP', minimumProtocol: 'SMB3', encryption: 'REQUIRED', aapl: true, multichannel: true, bindip: ['10.0.0.5'], description: 'Files, "quoted"' }, acceptDisconnect: true });
		await runShareSettings(writer, actor, input, facts());
		expect(calls()).toEqual([['smb.update', [{ description: 'Files, "quoted"', minimum_protocol: 'SMB3', encryption: 'REQUIRED', aapl_extensions: true, multichannel: true, bindip: ['10.0.0.5'] }]]]);
	});
	it('nfs.update gets one object with only the fields that differ', async () => {
		const input = parseShareSettingsInput({ action: 'nfs-update', changes: { protocols: ['NFSV4'], bindip: ['10.2.102.92'], mountdPort: 618, rpcstatdPort: null, userdManageGids: true }, acceptRestart: true, confirm: 'nfs' });
		await runShareSettings(writer, actor, input, facts({ nfs: nfs({ rpcstatd_port: null }) }));
		expect(calls()).toEqual([['nfs.update', [{ protocols: ['NFSV4'], bindip: ['10.2.102.92'], mountd_port: 618, userd_manage_gids: true }]]]);
	});
	it('can put a fixed port back to "TrueNAS chooses" (null is sent)', async () => {
		const input = parseShareSettingsInput({ action: 'nfs-update', changes: { mountdPort: null }, acceptRestart: true, confirm: 'nfs' });
		await runShareSettings(writer, actor, input, facts({ nfs: nfs({ mountd_port: 618 }) }));
		expect(calls()).toEqual([['nfs.update', [{ mountd_port: null }]]]);
	});
	it('audits requested first and names fields, never values (a description is free text)', async () => {
		const input = parseShareSettingsInput({ action: 'smb-update', changes: { description: 'hush-hush text', workgroup: 'LAB' }, acceptDisconnect: true });
		await runShareSettings(writer, actor, input, facts());
		const entries = audit.map((l) => JSON.parse(l.slice(8)) as { outcome: string; method?: string; target?: string });
		expect(entries[0]!.outcome).toBe('requested');
		expect(audit.join('\n')).not.toMatch(/hush-hush|LAB/);
		expect(entries.find((e) => e.target)!.target).toBe('change the SMB service settings (workgroup, description)');
	});
});

describe('the allowlist', () => {
	it('the two configs and the address lists are reads; the two updates are the only writes', () => {
		for (const m of ['smb.config', 'smb.bindip_choices', 'nfs.config', 'nfs.bindip_choices']) expect([m, isReadMethod(m), isWriteMethod(m)]).toEqual([m, true, false]);
		for (const m of ['smb.update', 'nfs.update']) expect([m, isReadMethod(m), isWriteMethod(m)]).toEqual([m, false, true]);
		for (const m of ['smb.unixcharset_choices', 'smb.reset', 'nfs.reset', 'nfs.add_principal', 'smb.status_override', 'sharing.smb.setacl']) expect([m, isWriteMethod(m)], m).toEqual([m, false]);
	});
});
