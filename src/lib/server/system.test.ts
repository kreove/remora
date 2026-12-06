import { describe, expect, it } from 'vitest';
import { serviceNote } from '../system.ts';
import { toServices, toSystem, toUpdate } from './system.ts';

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
