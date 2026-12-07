import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, EVENT_KINDS, parseConfig, type NotifyConfig } from '../notify.ts';
import { setAuditSink } from './audit.ts';
import type { Message } from './notify-mail.ts';
import { NotifyError, NotifyStore } from './notify-store.ts';
import { compose, conditionsOf, Notifier, type AlertLike, type PoolLike, type ServiceLike, type Sources } from './notifier.ts';

const on: NotifyConfig = { ...DEFAULT_CONFIG, enabled: true, host: 'mail.doman.dk', from: 'remora@doman.dk', to: ['kim@doman.dk'] };
const pool = (name: string, used: number, extra: Partial<PoolLike> = {}): PoolLike => ({ name, status: 'ONLINE', healthy: true, size: 100, allocated: used, free: 100 - used, ...extra });
const svc = (name: string, running: boolean, tone = running ? 'ok' : 'bad'): ServiceLike => ({ name, label: name === 'cifs' ? 'SMB' : name.toUpperCase(), running, tone, note: running ? null : '2 enabled shares need it, so they do not work.' });
const alert = (id: string, level: string, text = 'something happened', extra: Partial<AlertLike> = {}): AlertLike => ({ uuid: id, level, text, formatted: null, dismissed: false, ...extra });

describe('conditionsOf', () => {
	const none = { pools: [], alerts: [], services: [] };

	it('reports pools at 80% (amber) and 90% (red) with what is left, and nothing below', () => {
		const c = conditionsOf(on, { ...none, pools: [pool('a', 70), pool('b', 85), pool('c', 96, { usable_left: 1.87 * 1024 ** 4 })] });
		expect(c.map((x) => [x.key, x.level])).toEqual([['space:c', 'bad'], ['space:b', 'warn']]);
		expect(c[0]!.title).toBe('Pool c is 96% full');
		expect(c[0]!.text).toMatch(/1\.87 TiB left for data/);
	});

	it('reports a pool that is not online, red when it cannot be used and amber when degraded', () => {
		const c = conditionsOf(on, { ...none, pools: [pool('a', 10, { status: 'DEGRADED' }), pool('b', 10, { status: 'FAULTED' }), pool('c', 10, { healthy: false })] });
		expect(c.map((x) => [x.key, x.level])).toEqual([['health:a', 'warn'], ['health:b', 'bad'], ['health:c', 'warn']]);
	});

	it('reports alerts at or above the level, skips dismissed ones and uses the readable text', () => {
		const alerts = [alert('1', 'NOTICE'), alert('2', 'WARNING', 'raw %(x)s', { formatted: 'Disk <b>sda</b> is warm' }), alert('3', 'CRITICAL'), alert('4', 'CRITICAL', 'gone', { dismissed: true }), alert('5', 'ERROR', 'x', { uuid: undefined, id: 'abc' })];
		const c = conditionsOf(on, { ...none, alerts });
		expect(c.map((x) => [x.key, x.level])).toEqual([['alert:2', 'warn'], ['alert:3', 'bad'], ['alert:abc', 'bad']]);
		expect(c[0]!.text).toBe('Disk sda is warm');
		expect(conditionsOf({ ...on, minAlertLevel: 'CRITICAL' }, { ...none, alerts }).map((x) => x.key)).toEqual(['alert:3']);
	});

	it('reports a service that is stopped while shares need it, unless Remora stopped it', () => {
		const services = [svc('cifs', false), svc('nfs', true), svc('ftp', false, '')];
		expect(conditionsOf(on, { ...none, services }).map((x) => x.key)).toEqual(['service:cifs']);
		expect(conditionsOf(on, { ...none, services }, new Set(['cifs']))).toEqual([]);
		expect(conditionsOf(on, { ...none, services: null })).toEqual([]);
	});

	it('only looks at what is switched on', () => {
		const events = { ...DEFAULT_CONFIG.events, ...Object.fromEntries(EVENT_KINDS.map((k) => [k, false])) } as NotifyConfig['events'];
		expect(conditionsOf({ ...on, events }, { pools: [pool('a', 99, { status: 'FAULTED' })], alerts: [alert('1', 'CRITICAL')], services: [svc('cifs', false)] })).toEqual([]);
	});
});

describe('conditionsOf, the other kinds', () => {
	const none = { pools: [], alerts: [], services: [] };
	const NOW = Date.UTC(2026, 11, 7);

	it('reports a pool forecast to fill within 60 days: amber, red inside 14', () => {
		const forecasts = [
			{ pool: 'a', daysLeft: 90, perDay: 1e9, left: 9e10 },
			{ pool: 'b', daysLeft: 45, perDay: 4 * 1024 ** 3, left: 2 * 1024 ** 4 },
			{ pool: 'c', daysLeft: 9.4, perDay: 1e9, left: 9e9 },
			{ pool: 'd', daysLeft: null, perDay: null, left: null }
		];
		const c = conditionsOf(on, { ...none, forecasts });
		expect(c.map((x) => [x.key, x.level])).toEqual([['forecast:b', 'warn'], ['forecast:c', 'bad']]);
		expect(c[0]!.title).toBe('Pool b is forecast to be full in about 6 weeks');
		expect(c[0]!.text).toMatch(/growing by about 4.00 GiB a day and 2\.00 TiB is left for data/);
	});

	it('reports apps with an update and failed snapshot tasks', () => {
		const apps = [{ name: 'plex', upgrade_available: true, latest_version: '1.2.3' }, { name: 'sonarr', upgrade_available: false }, { upgrade_available: true }];
		const snapshotTasks = [{ id: 3, dataset: 'vault', state: { state: 'ERROR', error: 'dataset is busy' } }, { id: 4, dataset: 'minivault', state: { state: 'FINISHED' } }];
		const c = conditionsOf(on, { ...none, apps, snapshotTasks });
		expect(c.map((x) => [x.key, x.level, x.title])).toEqual([
			['app:plex', 'warn', 'App plex has an update (1.2.3)'],
			['task:3', 'bad', 'Snapshot task for vault failed']
		]);
		expect(c[1]!.text).toMatch(/dataset is busy/);
	});

	it('reports a port with an address and no link, and certificates that end soon, red inside a week', () => {
		const net = {
			interfaces: [
				{ name: 'eno2', kind: 'physical' as const, description: 'Management', up: false, media: null, mtu: 1500, addresses: ['10.2.1.93/24'], dhcp: false, parent: null, vlan: null, members: [] },
				{ name: 'eno1', kind: 'physical' as const, description: '', up: false, media: null, mtu: 1500, addresses: [], dhcp: false, parent: null, vlan: null, members: [] }
			],
			certificates: [
				{ id: 1, name: 'web', kind: 'certificate' as const, commonName: null, san: [], key: null, validFrom: null, validUntil: NOW + 20 * 86_400_000, expired: false, daysLeft: 20 },
				{ id: 2, name: 'old', kind: 'certificate' as const, commonName: null, san: [], key: null, validFrom: null, validUntil: NOW + 3 * 86_400_000, expired: false, daysLeft: 3 },
				{ id: 3, name: 'later', kind: 'certificate' as const, commonName: null, san: [], key: null, validFrom: null, validUntil: NOW + 300 * 86_400_000, expired: false, daysLeft: 300 }
			]
		};
		const c = conditionsOf(on, { ...none, network: net, now: NOW });
		expect(c.map((x) => [x.key, x.level])).toEqual([['net:eno2', 'bad'], ['cert:1', 'warn'], ['cert:2', 'bad']]);
		expect(c[0]!.title).toBe('Network port eno2 is down');
		expect(conditionsOf(on, { ...none, network: null, now: NOW })).toEqual([]);
	});

	it('reports the Entra secret from 45 days, red inside 14', () => {
		const at = (days: number) => NOW + days * 86_400_000;
		expect(conditionsOf(on, { ...none, secretExpiresAt: at(60), now: NOW })).toEqual([]);
		const amber = conditionsOf(on, { ...none, secretExpiresAt: at(40), now: NOW });
		expect(amber.map((x) => [x.key, x.level])).toEqual([['cert:entra', 'warn']]);
		expect(amber[0]!.title).toMatch(/Entra client secret expires on 2027-01-16 \(in 40 days\)/);
		expect(conditionsOf(on, { ...none, secretExpiresAt: at(10), now: NOW })[0]!.level).toBe('bad');
		expect(conditionsOf(on, { ...none, secretExpiresAt: at(-2), now: NOW })[0]!.title).not.toMatch(/sign-in/);
	});

	it('leaves a kind alone when it is switched off', () => {
		const events = { ...on.events, forecast: false, apps: false, tasks: false, network: false, certificates: false };
		expect(conditionsOf({ ...on, events }, { ...none, forecasts: [{ pool: 'b', daysLeft: 5, perDay: 1, left: 1 }], apps: [{ name: 'x', upgrade_available: true }], snapshotTasks: [{ id: 1, dataset: 'v', state: { state: 'ERROR' } }], secretExpiresAt: NOW, now: NOW })).toEqual([]);
	});
});

describe('compose', () => {
	const c = (title: string, level: 'warn' | 'bad' = 'bad') => ({ key: title, kind: 'space' as const, level, title, text: `${title}: details` });
	it('puts one problem in the subject', () => {
		const m = compose('file03', [c('Pool vault is 96% full')], [], []);
		expect(m.subject).toBe('[Remora] file03: Pool vault is 96% full');
		expect(m.text).toMatch(/\[RED\] Pool vault is 96% full\n {2}Pool vault is 96% full: details/);
	});
	it('counts several, and says resolved', () => {
		expect(compose('file03', [c('a'), c('b', 'warn')], [c('c')], ['d']).subject).toBe('[Remora] file03: 3 problems, 1 resolved');
		expect(compose('file03', [], [], ['Pool vault is 96% full']).subject).toBe('[Remora] file03: resolved: Pool vault is 96% full');
		expect(compose('file03', [c('a', 'warn')], [], []).text).toMatch(/\[AMBER\]/);
	});
});

describe('Notifier', () => {
	let dir: string;
	let file: string;
	let store: NotifyStore;
	let sent: Message[];
	let fail: boolean;
	let pools: PoolLike[];
	let alerts: AlertLike[];
	let services: ServiceLike[];
	let ready: boolean;
	// the other kinds of event: quiet by default, filled in by the tests that need them
	let extraSources: Pick<Sources, 'forecasts' | 'apps' | 'snapshotTasks' | 'network' | 'secretExpiresAt' | 'summary'>;
	// look the source up at each call, so a test can swap it after the notifier was made
	const delegate = () => ({ forecasts: () => extraSources.forecasts(), apps: () => extraSources.apps(), snapshotTasks: () => extraSources.snapshotTasks(), network: () => extraSources.network(), secretExpiresAt: () => extraSources.secretExpiresAt(), summary: (n: number) => extraSources.summary(n) });
	let clock: number;
	let notifier: Notifier;
	const actor = { id: 'u', name: 'Kim' };
	const tick = async (minutes = 1) => {
		clock += minutes * 60_000;
		await notifier.check();
	};

	beforeEach(async () => {
		setAuditSink(() => {});
		dir = await mkdtemp(path.join(tmpdir(), 'remora-notify-'));
		file = path.join(dir, 'notify.json');
		store = await NotifyStore.open(file);
		sent = [];
		fail = false;
		pools = [pool('vault', 96)];
		alerts = [];
		services = [svc('cifs', true), svc('nfs', true)];
		ready = true;
		extraSources = { forecasts: () => [], apps: () => [], snapshotTasks: () => [], network: async () => null, secretExpiresAt: () => null, summary: async () => ({ host: 'file03', pools: [], attention: [], update: null, apps: [], nfsClients: null, problems: [] }) };
		clock = 1_000_000;
		notifier = new Notifier({
			store,
			now: () => clock,
			sources: { ready: () => ready, host: () => 'file03', pools: () => pools, alerts: () => alerts, services: async () => services, ...delegate() },
			send: async (_c, _p, m) => {
				if (fail) throw new Error('relay refused');
				sent.push(m);
			}
		});
		await store.save(actor, on, null);
	});
	afterEach(async () => {
		setAuditSink((l) => console.log(l));
		await rm(dir, { recursive: true, force: true });
	});

	it('records what is already wrong when switched on and mails only what appears afterwards', async () => {
		await tick();
		expect(sent).toEqual([]);
		expect(Object.keys(store.active)).toEqual(['space:vault']);
		await tick();
		await tick();
		expect(sent).toEqual([]);
		alerts = [alert('x', 'CRITICAL', 'A disk failed')];
		await tick();
		expect(sent).toEqual([]); // seen once: not yet
		await tick();
		expect(sent).toHaveLength(1);
		expect(sent[0]!.subject).toBe('[Remora] file03: TrueNAS alert (critical): A disk failed');
		await tick();
		await tick();
		expect(sent).toHaveLength(1); // reported once
	});

	it('does not repeat itself after a restart', async () => {
		await tick();
		alerts = [alert('x', 'CRITICAL')];
		await tick();
		await tick();
		expect(sent).toHaveLength(1);
		const again = await NotifyStore.open(file);
		const second = new Notifier({ store: again, now: () => clock, sources: { ready: () => true, host: () => 'file03', pools: () => pools, alerts: () => alerts, services: async () => services, ...delegate() }, send: async (_c, _p, m) => void sent.push(m) });
		clock += 60_000;
		await second.check();
		clock += 60_000;
		await second.check();
		expect(sent).toHaveLength(1);
	});

	it('tells when a pool gets worse and when a problem is gone, if asked to', async () => {
		pools = [pool('vault', 85)];
		await tick();
		pools = [pool('vault', 92)];
		await tick();
		await tick();
		expect(sent.map((m) => m.subject)).toEqual(['[Remora] file03: Pool vault is 92% full']);
		expect(sent[0]!.text).toMatch(/Got worse/);
		pools = [pool('vault', 50)];
		await tick();
		expect(sent).toHaveLength(1); // gone once: not yet
		await tick();
		expect(sent.map((m) => m.subject).at(-1)).toBe('[Remora] file03: resolved: Pool vault is 92% full');
		expect(store.active).toEqual({});
	});

	it('stays quiet about cleared problems when told to', async () => {
		await store.save(actor, { ...on, tellWhenCleared: false }, null);
		pools = [pool('vault', 96)];
		await tick();
		pools = [pool('vault', 10)];
		await tick();
		await tick();
		expect(sent).toEqual([]);
		expect(store.active).toEqual({});
	});

	it('does not conclude anything while TrueNAS cannot be reached, and ignores a blip', async () => {
		await tick();
		pools = [];
		ready = false;
		await tick();
		await tick();
		await tick();
		expect(sent).toEqual([]);
		expect(Object.keys(store.active)).toEqual(['space:vault']);
		ready = true;
		pools = [pool('vault', 96)];
		await tick();
		expect(sent).toEqual([]);
	});

	it('does not report a service that Remora stopped, and reports one that stopped by itself', async () => {
		await tick();
		notifier.expectStopped('cifs');
		services = [svc('cifs', false), svc('nfs', true)];
		await tick();
		await tick();
		await tick();
		expect(sent).toEqual([]);
		services = [svc('cifs', true), svc('nfs', true)]; // started again: forgotten
		await tick();
		services = [svc('cifs', false), svc('nfs', true)];
		await tick();
		await tick();
		expect(sent.map((m) => m.subject)).toEqual(['[Remora] file03: SMB is not running']);
	});

	it('keeps trying after a failed send, no more than every ten minutes, and marks nothing as reported meanwhile', async () => {
		await tick();
		fail = true;
		alerts = [alert('x', 'CRITICAL')];
		await tick();
		await tick();
		expect(sent).toEqual([]);
		expect(notifier.status().log[0]).toMatchObject({ outcome: 'failed', error: 'relay refused' });
		const failures = notifier.status().log.length;
		await tick(1);
		expect(notifier.status().log.length).toBe(failures); // inside the retry wait
		fail = false;
		await tick(11);
		expect(sent).toHaveLength(1);
		expect(Object.keys(store.active)).toContain('alert:x');
	});

	it('does nothing when switched off', async () => {
		await store.save(actor, { ...on, enabled: false }, null);
		alerts = [alert('x', 'CRITICAL')];
		await tick();
		await tick();
		await tick();
		expect(sent).toEqual([]);
		expect(notifier.status().lastCheck).toBeNull();
	});

	it('records what is wrong when a new kind of event is added, without mailing it', async () => {
		await store.save(actor, { ...on, events: { ...on.events, alerts: false } }, null);
		await tick();
		alerts = [alert('x', 'CRITICAL')];
		await tick();
		await tick();
		expect(sent).toEqual([]);
		await store.save(actor, on, null);
		await tick();
		await tick();
		await tick();
		expect(sent).toEqual([]);
		expect(Object.keys(store.active)).toEqual(expect.arrayContaining(['alert:x']));
	});

	it('reports a pool forecast that appears, once, and a failed snapshot task', async () => {
		await tick();
		extraSources.forecasts = () => [{ pool: 'vault', daysLeft: 30, perDay: 1e9, left: 3e10 }];
		extraSources.snapshotTasks = () => [{ id: 9, dataset: 'vault', state: { state: 'ERROR', error: 'busy' } }];
		await tick();
		expect(sent).toEqual([]);
		await tick();
		expect(sent).toHaveLength(1);
		expect(sent[0]!.subject).toBe('[Remora] file03: 2 problems');
		expect(sent[0]!.text).toMatch(/forecast to be full in about 4 weeks/);
		await tick();
		await tick();
		expect(sent).toHaveLength(1);
	});

	it('does not conclude that a certificate or port problem is gone when the network could not be read', async () => {
		extraSources.network = async () => ({ interfaces: [], certificates: [{ id: 1, name: 'web', kind: 'certificate', commonName: null, san: [], key: null, validFrom: null, validUntil: 0, expired: true, daysLeft: -1 }] });
		await tick(); // recorded
		expect(Object.keys(store.active)).toContain('cert:1');
		extraSources.network = async () => null;
		await tick();
		await tick();
		await tick();
		expect(sent).toEqual([]);
		expect(Object.keys(store.active)).toContain('cert:1');
	});

	describe('the weekly summary', () => {
		const weekly = { enabled: true, day: 1, hour: 8, timezone: 'Europe/Copenhagen' };
		const MON_0759 = Date.UTC(2026, 11, 7, 6, 59); // 07:59 in Copenhagen, one minute before the slot
		beforeEach(async () => {
			await store.save(actor, { ...on, weekly }, null);
			await store.markWeekly(Date.UTC(2026, 11, 5)); // the last one went out the Saturday before
			clock = MON_0759;
		});

		it('is sent when its slot comes, once', async () => {
			await notifier.check();
			expect(sent).toEqual([]);
			await tick(); // 08:00
			expect(sent.map((m) => m.subject)).toEqual(['[Remora] file03: weekly summary, all quiet']);
			expect(store.lastWeekly).toBe(Date.UTC(2026, 11, 7, 7, 0));
			await tick();
			await tick(60);
			expect(sent).toHaveLength(1);
		});

		it('is not sent late for a slot that passed before it was switched on, and is not repeated after a restart', async () => {
			await store.markWeekly(Date.UTC(2026, 11, 7, 7, 0));
			await tick();
			await tick(120);
			expect(sent).toEqual([]);
			const again = await NotifyStore.open(file);
			expect(again.lastWeekly).toBe(Date.UTC(2026, 11, 7, 7, 0));
		});

		it('is tried again after ten minutes when it could not be sent, and counts as sent only once it was', async () => {
			fail = true;
			await tick();
			expect(notifier.status().log[0]).toMatchObject({ outcome: 'failed' });
			await tick(5);
			expect(notifier.status().log).toHaveLength(1);
			fail = false;
			await tick(6);
			expect(sent).toHaveLength(1);
		});

		it('says how many things need a look in the subject', async () => {
			extraSources.summary = async () => ({ host: 'file03', pools: [], attention: ['Pool vault is 96% full', 'A disk is warm'], update: null, apps: [], nfsClients: 17, problems: [] });
			await tick();
			expect(sent[0]!.subject).toBe('[Remora] file03: weekly summary, 2 things to look at');
		});

		it('is not sent when switched off, and "send now" works whatever the schedule says', async () => {
			await store.save(actor, { ...on, weekly: { ...weekly, enabled: false } }, null);
			await tick();
			await tick(60);
			expect(sent).toEqual([]);
			await notifier.sendSummary();
			expect(sent).toHaveLength(1);
			expect(notifier.status().log[0]).toMatchObject({ outcome: 'sent' });
		});
	});

	it('can send a test message with settings that are not saved yet, and logs it', async () => {
		await notifier.sendTest({ ...on, host: 'other.doman.dk' }, 'pw');
		expect(sent[0]!.subject).toBe('[Remora] Test message from file03');
		fail = true;
		await expect(notifier.sendTest()).rejects.toThrow('relay refused');
		expect(notifier.status().log.map((e) => e.outcome)).toEqual(['failed', 'sent']);
	});
});

describe('NotifyStore', () => {
	let dir: string;
	let file: string;
	let audit: string[];
	const actor = { id: 'u', name: 'Kim' };
	beforeEach(async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'remora-notify-'));
		file = path.join(dir, 'notify.json');
		audit = [];
		setAuditSink((l) => audit.push(l));
	});
	afterEach(async () => {
		setAuditSink((l) => console.log(l));
		await rm(dir, { recursive: true, force: true });
	});

	it('keeps the password out of the audit log, and says it was changed', async () => {
		const store = await NotifyStore.open(file);
		await store.save(actor, on, { set: 'hunter2-very-secret' });
		expect(store.passwordSet).toBe(true);
		expect(audit.join('\n')).not.toMatch(/hunter2/);
		expect(audit.join('\n')).toMatch(/password changed/);
		expect(JSON.parse(await readFile(file, 'utf8')).password).toBe('hunter2-very-secret');
		await store.save(actor, on, { clear: true });
		expect(store.passwordSet).toBe(false);
		expect(audit.at(-1)).toMatch(/"outcome":"ok"/);
	});

	it('keeps the password when only other settings change, and survives a reopen', async () => {
		const store = await NotifyStore.open(file);
		await store.save(actor, on, { set: 'pw1' });
		await store.save(actor, { ...on, port: 25 }, null);
		const again = await NotifyStore.open(file);
		expect(again.secret).toBe('pw1');
		expect(again.config.port).toBe(25);
	});

	it('refuses the change when the audit log cannot be written, and leaves things as they were', async () => {
		const store = await NotifyStore.open(file);
		await store.save(actor, on, null);
		setAuditSink(() => {
			throw new Error('disk full');
		});
		await expect(store.save(actor, { ...on, port: 25 }, null)).rejects.toThrow();
		expect(store.config.port).toBe(587);
	});

	it('refuses a file it cannot understand rather than overwriting it', async () => {
		const { writeFile } = await import('node:fs/promises');
		await writeFile(file, '{ not json');
		const store = await NotifyStore.open(file);
		expect(store.problem).toMatch(/isn't valid/);
		await expect(store.save(actor, on, null)).rejects.toBeInstanceOf(NotifyError);
		expect(await readFile(file, 'utf8')).toBe('{ not json');
		expect(parseConfig(store.config).config.enabled).toBe(false);
	});
});
