import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, type NotifyConfig } from '../notify.ts';
import { setAuditSink } from './audit.ts';
import { NotifyStore } from './notify-store.ts';

const on: NotifyConfig = { ...DEFAULT_CONFIG, enabled: true, host: 'mail.example.test', from: 'remora@example.test', to: ['kim@example.test'] };
const actor = { id: 'u', name: 'Kim' };
const cond = (title: string) => ({ level: 'bad' as const, title, since: 1000 });

describe('NotifyStore, one memory per server', () => {
	let dir: string;
	let file: string;
	beforeEach(async () => {
		setAuditSink(() => {});
		dir = await mkdtemp(path.join(tmpdir(), 'remora-notify-store-'));
		file = path.join(dir, 'notify.json');
	});
	afterEach(async () => {
		setAuditSink((l) => console.log(l));
		await rm(dir, { recursive: true, force: true });
	});

	it('keeps what was reported separately for each server, across a restart', async () => {
		const store = await NotifyStore.open(file);
		await store.save(actor, on, null);
		await store.recordActive({ 'space:vault': cond('Pool vault is 96% full') });
		const nas2 = store.forServer('nas2');
		expect(nas2.active).toEqual({});
		expect(nas2.baselined).toBe(false);
		await nas2.recordActive({ 'health:tank': cond('Pool tank is degraded') });
		await nas2.markWeekly(5000);
		expect(Object.keys(store.active)).toEqual(['space:vault']);
		expect(store.lastWeekly).toBeNull();
		const again = await NotifyStore.open(file);
		expect(Object.keys(again.active)).toEqual(['space:vault']);
		expect(Object.keys(again.forServer('nas2').active)).toEqual(['health:tank']);
		expect(again.forServer('nas2').lastWeekly).toBe(5000);
		expect(again.forServer('primary').baselined).toBe(true);
	});

	it('shares the settings and the password between servers', async () => {
		const store = await NotifyStore.open(file);
		await store.save(actor, on, { set: 'hunter22-hunter22' });
		const nas2 = store.forServer('nas2');
		expect(nas2.config.host).toBe('mail.example.test');
		expect(nas2.secret).toBe('hunter22-hunter22');
	});

	it('starts every server over (records, does not mail) when a kind is switched on', async () => {
		const store = await NotifyStore.open(file);
		await store.save(actor, { ...on, events: { ...on.events, disks: false } }, null);
		await store.recordActive({ a: cond('a') });
		await store.forServer('nas2').recordActive({ b: cond('b') });
		await store.save(actor, { ...on, events: { ...on.events, disks: true } }, null);
		expect(store.baselined).toBe(false);
		expect(store.forServer('nas2').baselined).toBe(false);
		expect(store.forServer('nas2').active).toEqual({});
	});

	it('forgets a removed server', async () => {
		const store = await NotifyStore.open(file);
		await store.save(actor, on, null);
		await store.forServer('nas2').recordActive({ b: cond('b') });
		await store.forget('nas2');
		expect(JSON.parse(await readFile(file, 'utf8')).servers.nas2).toBeUndefined();
		expect((await NotifyStore.open(file)).forServer('nas2').active).toEqual({});
	});

	it('reads a version 1 file as the primary server and writes version 2 on the next change', async () => {
		await writeFile(file, JSON.stringify({ version: 1, config: on, password: null, active: { 'space:vault': cond('Pool vault is 96% full') }, baselined: true, lastWeekly: 777 }));
		const store = await NotifyStore.open(file);
		expect(store.problem).toBeNull();
		expect(Object.keys(store.active)).toEqual(['space:vault']);
		expect(store.baselined).toBe(true);
		expect(store.lastWeekly).toBe(777);
		await store.markWeekly(888);
		const body = JSON.parse(await readFile(file, 'utf8'));
		expect(body.version).toBe(2);
		expect(body.servers.primary.lastWeekly).toBe(888);
		expect(body.active).toBeUndefined();
	});
});
