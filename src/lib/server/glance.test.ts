import { describe, expect, it } from 'vitest';
import { toGlance, type GlanceInput } from './glance.ts';
import type { SystemResponse } from '../system.ts';
import type { NetworkResponse } from '../network.ts';

const NOW = Date.UTC(2026, 11, 11);
const system = (over: Partial<SystemResponse> = {}): SystemResponse => ({
	version: '25.10.8',
	services: [
		{ name: 'cifs', label: 'SMB', running: true, state: 'RUNNING', atBoot: true, sharesUsing: 3, note: null, tone: 'ok' },
		{ name: 'nfs', label: 'NFS', running: false, state: 'STOPPED', atBoot: true, sharesUsing: 2, note: 'x', tone: 'bad' },
		{ name: 'ssh', label: 'SSH', running: false, state: 'STOPPED', atBoot: false, sharesUsing: 0, note: null, tone: '' }
	],
	update: { code: 'NORMAL', train: 't', profile: 'GENERAL', newVersion: '25.10.9', checksAutomatically: true, error: null },
	nfsClients: 17,
	nfsClientList: [],
	notes: [
		{ tone: 'bad', text: 'NFS is not running.' },
		{ tone: 'info', text: 'TrueNAS has an update.' }
	],
	problems: [],
	readAt: NOW,
	...over
});
const network = (): NetworkResponse => ({
	interfaces: [],
	settings: null,
	routes: null,
	certificates: [
		{ id: 1, name: 'ca', kind: 'ca', commonName: null, san: [], key: null, validFrom: null, validUntil: null, expired: false, daysLeft: 3, fingerprint: null, acmeUri: null, renewDays: null, usedByUi: false },
		{ id: 2, name: 'truenas_default', kind: 'certificate', commonName: null, san: [], key: null, validFrom: null, validUntil: null, expired: false, daysLeft: 20, fingerprint: null, acmeUri: null, renewDays: null, usedByUi: false },
		{ id: 3, name: 'later', kind: 'certificate', commonName: null, san: [], key: null, validFrom: null, validUntil: null, expired: false, daysLeft: 300, fingerprint: null, acmeUri: null, renewDays: null, usedByUi: false }
	],
	notes: [{ tone: 'warn', text: 'Certificate truenas_default ends in 20 days.' }],
	problems: [],
	readAt: NOW
});
const input = (over: Partial<GlanceInput> = {}): GlanceInput => ({
	system: system(),
	network: network(),
	disks: [
		{ pool: 'vault', name: 'sda', model: null, type: 'HDD', temperature: 34, readErrors: 0, writeErrors: 0, checksumErrors: 0 },
		{ pool: 'vault', name: 'sdb', model: null, type: 'HDD', temperature: 56, readErrors: 1, writeErrors: 0, checksumErrors: 0 },
		{ pool: 'mini', name: 'sdc', model: null, type: 'SSD', temperature: 0, readErrors: 0, writeErrors: 0, checksumErrors: 0 }
	],
	quotas: [
		{ dataset: 'vault/a', kind: 'quota', limit: 100, used: 50, warnAt: 80, criticalAt: 95 },
		{ dataset: 'vault/b/very', kind: 'quota', limit: 100, used: 96, warnAt: 80, criticalAt: 95 },
		{ dataset: 'vault/c', kind: 'refquota', limit: 100, used: 85, warnAt: 80, criticalAt: 95 },
		{ dataset: 'vault/d', kind: 'quota', limit: 100, used: 10, warnAt: 80, criticalAt: 95 }
	],
	pools: [
		{ name: 'vault', change7: 1000, forecast: { state: 'ok', perDay: 1, days: 30, daysLeft: 10, fullAt: NOW } },
		{ name: 'mini', change7: null, forecast: { state: 'ok', perDay: 1, days: 30, daysLeft: 500, fullAt: NOW } }
	],
	problems: [],
	now: NOW,
	...over
});

describe('toGlance', () => {
	const g = toGlance(input(), '25.10.8');

	it('lists the services that matter and the NFS client count', () => {
		expect(g.services.map((s) => s.name)).toEqual(['cifs', 'nfs']);
		expect(g.nfsClients).toBe(17);
	});
	it('reports the update on offer and the running version', () => {
		expect(g.update).toEqual({ current: '25.10.8', newVersion: '25.10.9', code: 'NORMAL' });
	});
	it('finds the hottest disk (a 0 reading is no reading) and counts disks with errors', () => {
		expect(g.disks).toEqual({ count: 3, hottest: { name: 'sdb', pool: 'vault', temperature: 56, tone: 'bad' }, withErrors: 1 });
	});
	it('picks the three fullest datasets with a quota, once each, with their level', () => {
		expect(g.quotas?.count).toBe(4);
		expect(g.quotas?.top).toEqual([
			{ dataset: 'vault/b/very', kind: 'quota', percent: 96, tone: 'bad' },
			{ dataset: 'vault/c', kind: 'refquota', percent: 85, tone: 'warn' },
			{ dataset: 'vault/a', kind: 'quota', percent: 50, tone: '' }
		]);
	});
	it('counts a dataset once when it has both a quota and a quota for itself', () => {
		const both = toGlance(input({ quotas: [{ dataset: 'vault/x', kind: 'quota', limit: 100, used: 70, warnAt: 80, criticalAt: 95 }, { dataset: 'vault/x', kind: 'refquota', limit: 100, used: 77, warnAt: 80, criticalAt: 95 }] }), null);
		expect(both.quotas?.top).toEqual([{ dataset: 'vault/x', kind: 'refquota', percent: 77, tone: '' }]);
	});
	it('takes the certificate that ends first, never a CA', () => {
		expect(g.certificate).toEqual({ name: 'truenas_default', daysLeft: 20, tone: 'warn' });
	});
	it('collects what needs a look, worst first, without info notes or repeats', () => {
		const texts = g.notes.map((n) => n.text);
		expect(texts).not.toContain('TrueNAS has an update.');
		expect(g.notes[0]?.tone).toBe('bad');
		expect(g.notes.filter((n) => n.tone === 'bad').length).toBe(g.notes.findIndex((n) => n.tone !== 'bad') === -1 ? g.notes.length : g.notes.findIndex((n) => n.tone !== 'bad'));
		expect(texts).toContain('Pool vault is forecast to be full in 10 days.');
		expect(texts.some((t) => t.startsWith('Pool mini'))).toBe(false);
		expect(texts).toContain('Disk sdb is at 56 °C.');
		expect(texts.some((t) => t.startsWith('Disk sdb has errors'))).toBe(true);
		expect(texts.some((t) => t.startsWith('vault/b/very has used 96%'))).toBe(true);
		expect(new Set(texts).size).toBe(texts.length);
		expect(g.notes.find((n) => n.text.startsWith('Pool vault'))?.href).toBe('/space');
	});
	it('says null, not "fine", for what could not be read', () => {
		const none = toGlance(input({ system: null, network: null, disks: null, quotas: null, problems: ['System: x'] }), null);
		expect(none.disks).toBeNull();
		expect(none.quotas).toBeNull();
		expect(none.update).toBeNull();
		expect(none.certificate).toBeNull();
		expect(none.services).toEqual([]);
		expect(none.problems).toEqual(['System: x']);
	});
});
