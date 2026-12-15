import { describe, expect, it } from 'vitest';
import { serviceNote } from '../system.ts';
import { toNfsClients, toServices, toSmbClients, toSystem, toUpdate } from './system.ts';

const svc = (service: string, enable: boolean, state: string) => ({ id: 1, service, enable, state });
const SHARES = { cifs: 3, nfs: 2 };

describe('toServices', () => {
	it('puts what runs first, names the services, and counts the shares each needs', () => {
		const rows = toServices([svc('ftp', false, 'STOPPED'), svc('ssh', true, 'RUNNING'), svc('cifs', true, 'RUNNING'), svc('nfs', true, 'RUNNING')], SHARES);
		expect(rows.map((r) => r.name)).toEqual(['nfs', 'cifs', 'ssh', 'ftp']);
		expect(rows.filter((r) => r.running).length).toBe(3);
		expect(rows.at(-1)!.name).toBe('ftp');
		expect(rows.find((r) => r.name === 'cifs')).toMatchObject({ label: 'SMB (Windows file sharing)', sharesUsing: 3, atBoot: true, tone: 'ok', note: null });
		expect(rows.find((r) => r.name === 'nfs')!.sharesUsing).toBe(2);
		expect(rows.find((r) => r.name === 'ssh')!.sharesUsing).toBe(0);
	});

	it('shows an unknown service under its own name', () => {
		expect(toServices([svc('mystery', false, 'STOPPED')], SHARES)[0]).toMatchObject({ name: 'mystery', label: 'mystery', tone: '' });
	});

	it('copes with junk', () => {
		expect(toServices(null, SHARES)).toEqual([]);
		expect(toServices([null, 3, {}, { service: 'ssh' }], SHARES)).toHaveLength(1);
	});
});

describe('serviceNote', () => {
	const base = { label: 'X', sharesUsing: 0 };
	it('is red when a stopped service has enabled shares', () => {
		expect(serviceNote({ ...base, running: false, atBoot: true, sharesUsing: 1 })).toMatchObject({ tone: 'bad', note: expect.stringMatching(/1 enabled share needs it/) });
		expect(serviceNote({ ...base, running: false, atBoot: false, sharesUsing: 2 }).note).toMatch(/2 enabled shares need it, so they do not work/);
	});

	it('warns when boot and now disagree', () => {
		expect(serviceNote({ ...base, running: false, atBoot: true }).tone).toBe('warn');
		expect(serviceNote({ ...base, running: true, atBoot: false })).toMatchObject({ tone: 'warn', note: expect.stringMatching(/after the next restart/) });
	});

	it('is quiet for running-and-boot, and for stopped-and-off', () => {
		expect(serviceNote({ ...base, running: true, atBoot: true })).toEqual({ tone: 'ok', note: null });
		expect(serviceNote({ ...base, running: false, atBoot: false })).toEqual({ tone: '', note: null });
	});
});

describe('toUpdate', () => {
	const config = { id: 1, autocheck: true, profile: 'GENERAL' };

	it('reads the current version info and says there is no update', () => {
		const u = toUpdate({ code: 'NORMAL', status: { current_version: { train: 'TrueNAS-SCALE-Goldeye', profile: 'GENERAL', matches_profile: true }, new_version: null }, error: null }, config);
		expect(u).toEqual({ code: 'NORMAL', train: 'TrueNAS-SCALE-Goldeye', profile: 'GENERAL', newVersion: null, checksAutomatically: true, error: null });
	});

	it('finds a newer version wherever its name sits', () => {
		const mk = (nv: unknown) => toUpdate({ code: 'NORMAL', status: { current_version: {}, new_version: nv }, error: null }, config)!.newVersion;
		expect(mk('25.10.9')).toBe('25.10.9');
		expect(mk({ version: '25.10.9' })).toBe('25.10.9');
		expect(mk({ manifest: { version: '26.04.0' } })).toBe('26.04.0');
		expect(mk({ something: 1 })).toBe('a newer version');
	});

	it('is null when TrueNAS says nothing', () => {
		expect(toUpdate(null, config)).toBeNull();
		expect(toUpdate({}, config)).toBeNull();
	});
});

describe('toSystem', () => {
	const facts = (over: Record<string, unknown> = {}) => ({
		version: '25.10.8',
		services: [svc('cifs', true, 'RUNNING'), svc('nfs', true, 'RUNNING')],
		update: { code: 'NORMAL', status: { current_version: { train: 't', profile: 'GENERAL' }, new_version: null }, error: null },
		updateConfig: { autocheck: true },
		nfsClients: 17,
		enabledShares: SHARES,
		problems: [] as string[],
		...over
	});

	it('has no notes when all is well', () => {
		const r = toSystem(facts(), 1000);
		expect(r.notes).toEqual([]);
		expect(r.nfsClients).toBe(17);
		expect(r.version).toBe('25.10.8');
		expect(r.readAt).toBe(1000);
	});

	it('notes a stopped service that shares need, an update, a pending restart and failed checks', () => {
		const stopped = toSystem(facts({ services: [svc('cifs', true, 'STOPPED')] }));
		expect(stopped.notes[0]).toMatchObject({ tone: 'bad' });
		expect(stopped.notes[0]!.text).toMatch(/^SMB/);
		const upd = toSystem(facts({ update: { code: 'NORMAL', status: { current_version: {}, new_version: { version: '25.10.9' } }, error: null } }));
		expect(upd.notes.map((n) => n.text).join()).toMatch(/update: 25\.10\.9/);
		const reboot = toSystem(facts({ update: { code: 'REBOOT_REQUIRED', status: { current_version: {}, new_version: null }, error: null } }));
		expect(reboot.notes.map((n) => n.text).join()).toMatch(/needs a restart/);
		const err = toSystem(facts({ update: { code: 'ERROR', status: { current_version: {}, new_version: null }, error: 'no network' } }));
		expect(err.notes.map((n) => n.text).join()).toMatch(/could not check for updates: no network/);
		expect(toSystem(facts({ updateConfig: { autocheck: false } })).notes.map((n) => n.text).join()).toMatch(/not set to check/);
	});

	it('keeps going when parts are missing', () => {
		const r = toSystem(facts({ update: null, updateConfig: null, nfsClients: null, services: null, problems: ['Services: boom'] }));
		expect(r.update).toBeNull();
		expect(r.nfsClients).toBeNull();
		expect(r.services).toEqual([]);
		expect(r.problems).toEqual(['Services: boom']);
	});
});

describe('toNfsClients', () => {
	const v4 = (id: string, name: string, address: string, states: unknown[] = [], extra: Record<string, unknown> = {}) => ({
		id,
		info: { clientid: 1, address, status: 'confirmed', 'seconds from last renew': 12, name, 'minor version': 1, 'callback state': 'UP', 'Implementation name': 'Linux 6.18 x86_64', ...extra },
		states
	});

	it('keeps who a client is and how busy it is, drops the port and the Linux prefix', () => {
		const [c] = toNfsClients([v4('1', 'Linux NFSv4.1 cluster-01-worker', '10.2.110.193:962')], []);
		expect(c).toEqual({ id: '1', name: 'cluster-01-worker', address: '10.2.110.193', version: 'NFSv4.1', status: 'confirmed', idleSeconds: 12, callback: 'UP', export: null, opens: 0, writing: 0, locks: 0, delegations: 0 });
	});

	it('counts open files, writers, locks and delegations, and never passes a file name on', () => {
		const states = [
			{ a: { type: 'open', access: 'rw', deny: '--', superblock: '00:4e:407', filename: '/secret/plans.docx', owner: 'x' } },
			{ b: { type: 'open', access: 'r-', superblock: '00:4e:407', filename: '/other' } },
			{ c: { type: 'lock', superblock: '00:4e:407', filename: '/f', owner: 'y' } },
			{ d: { type: 'deleg', access: 'r', filename: '/g' } }
		];
		const [c] = toNfsClients([v4('1', 'dell-hvm-01', '10.1.1.1:900', states)], []);
		expect(c).toMatchObject({ opens: 2, writing: 1, locks: 1, delegations: 1 });
		expect(JSON.stringify(toNfsClients([v4('1', 'h', '10.1.1.1:900', states)], []))).not.toMatch(/secret|plans|owner/);
	});

	it('lists the busiest first, and NFSv3 clients with their export', () => {
		const busy = [{ a: { type: 'open', access: 'rw' } }];
		const list = toNfsClients([v4('1', 'Linux NFSv4.1 b-idle', '10.0.0.2:1'), v4('2', 'Linux NFSv4.1 a-busy', '10.0.0.3:1', busy)], [{ ip: '10.0.0.9', export: '/mnt/vault/media' }]);
		expect(list.map((c) => c.name ?? c.address)).toEqual(['a-busy', '10.0.0.9', 'b-idle']);
		expect(list[1]).toMatchObject({ version: 'NFSv3', export: '/mnt/vault/media', name: null });
	});

	it('handles IPv6 addresses, names without the prefix and junk', () => {
		expect(toNfsClients([v4('1', 'snet-plex01/10.2.102.93', '[fe80::1]:962')], [])[0]).toMatchObject({ name: 'snet-plex01/10.2.102.93', address: 'fe80::1' });
		expect(toNfsClients(null, undefined)).toEqual([]);
		expect(toNfsClients([null, 3, {}], [null, 'x'])).toHaveLength(1);
	});
});

describe('toSystem NFS clients', () => {
	const base = { version: null, services: [], update: null, updateConfig: null, enabledShares: { cifs: 0, nfs: 0 }, problems: [] };
	it('counts the listed clients, and falls back to the count TrueNAS gives when they could not be listed', () => {
		const listed = toSystem({ ...base, nfsClients: 99, nfsClients4: [{ id: '1', info: { name: 'x', address: '1.1.1.1:1' }, states: [] }], nfsClients3: [] });
		expect(listed.nfsClients).toBe(1);
		expect(listed.nfsClientList).toHaveLength(1);
		const fallback = toSystem({ ...base, nfsClients: 17, nfsClients4: null, nfsClients3: null });
		expect(fallback.nfsClients).toBe(17);
		expect(fallback.nfsClientList).toEqual([]);
	});
});

describe('toSmbClients', () => {
	// Field names as Samba's smbstatus --json writes them, which is what smb.status passes on.
	const session = (over: Record<string, unknown> = {}) => ({
		session_id: '11', uid: 1000, username: 'AD\\kim', groupname: 'x', creation_time: '2026-12-15T09:00:00.123456+01:00',
		remote_machine: '10.0.0.5', hostname: 'ipv4:10.0.0.5:51000', session_dialect: 'SMB3_11', encryption: { cipher: '-', degree: 'none' }, ...over
	});
	const tcon = (session_id: string, service: string, degree = 'none') => ({ tcon_id: `${session_id}-${service}`, session_id, service, encryption: { degree } });

	it('joins each session with its shares and leaves IPC$ out', () => {
		const [c] = toSmbClients([session()], [tcon('11', 'media'), tcon('11', 'IPC$'), tcon('11', 'backups'), tcon('99', 'other')], true);
		expect(c).toEqual({
			id: '11', user: 'AD\\kim', computer: '10.0.0.5', address: '10.0.0.5', protocol: 'SMB 3.1.1', encryption: 'none',
			shares: ['backups', 'media'], since: Date.parse('2026-12-15T08:00:00.123Z')
		});
	});

	it('drops the account for people who may not see accounts', () => {
		const out = toSmbClients([session()], [], false);
		expect(out[0]!.user).toBeNull();
		expect(JSON.stringify(out)).not.toContain('kim');
	});

	it('reads IPv6 addresses, older dialects and encryption', () => {
		const rows = toSmbClients(
			[session({ session_id: '1', hostname: 'ipv6:fd00::5:51000', session_dialect: 'SMB2_10', encryption: { degree: 'full' } }), session({ session_id: '2', session_dialect: 'SMB3_00' })],
			[tcon('2', 'media', 'full')],
			true
		);
		expect(rows.find((r) => r.id === '1')).toMatchObject({ address: 'fd00::5', protocol: 'SMB 2.1', encryption: 'full' });
		expect(rows.find((r) => r.id === '2')).toMatchObject({ protocol: 'SMB 3.0', encryption: 'partial' });
	});

	it('copes with junk', () => {
		expect(toSmbClients(null, null, true)).toEqual([]);
		expect(toSmbClients([null, 3, {}], 'x', true)).toHaveLength(1);
	});
});
