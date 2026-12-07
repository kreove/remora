import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, parseConfig, type NotifyConfig } from '../notify.ts';
import { setAuditSink } from './audit.ts';
import type { Message } from './notify-mail.ts';
import { NotifyError, NotifyStore } from './notify-store.ts';
import { compose, conditionsOf, Notifier, type AlertLike, type PoolLike, type ServiceLike } from './notifier.ts';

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
		const events = { space: false, alerts: false, services: false, health: false };
		expect(conditionsOf({ ...on, events }, { pools: [pool('a', 99, { status: 'FAULTED' })], alerts: [alert('1', 'CRITICAL')], services: [svc('cifs', false)] })).toEqual([]);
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
		clock = 1_000_000;
		notifier = new Notifier({
			store,
			now: () => clock,
			sources: { ready: () => ready, host: () => 'file03', pools: () => pools, alerts: () => alerts, services: async () => services },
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
		const second = new Notifier({ store: again, now: () => clock, sources: { ready: () => true, host: () => 'file03', pools: () => pools, alerts: () => alerts, services: async () => services }, send: async (_c, _p, m) => void sent.push(m) });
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
