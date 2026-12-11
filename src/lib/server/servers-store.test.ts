import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { parseAdd, parseUpdate, ServersError, ServersStore } from './servers-store.ts';

const FP = 'ab'.repeat(32);
const KEY = '1-abcdefghijklmnopqrstuvwxyz0123456789';
const actor = { id: 'u1', name: 'Kim' };
const add = (o: Record<string, unknown> = {}) => parseAdd({ name: 'Office NAS', host: 'nas2.lan', fingerprint: FP, readKey: KEY, ...o });

describe('parseAdd', () => {
	it('checks the fields, builds the id from the name and normalises host and fingerprint', () => {
		const s = add({ host: 'https://NAS2.lan/', writeKey: `${KEY}w` });
		expect(s).toEqual({ id: 'office-nas', name: 'Office NAS', host: 'NAS2.lan', fingerprint: FP.toUpperCase().match(/../g)!.join(':'), readKey: KEY, writeKey: `${KEY}w` });
		expect(add({ fingerprint: '' }).fingerprint).toBe('');
		expect(add({ id: 'backup' }).id).toBe('backup');
	});
	it('refuses what is wrong, with a reason that names the field', () => {
		const bad = (o: Record<string, unknown>) => () => add(o);
		expect(bad({ name: '' })).toThrow(/name/);
		expect(bad({ name: 'x'.repeat(41) })).toThrow(/name/);
		expect(bad({ name: '!!!' })).toThrow(/id/);
		expect(bad({ id: 'primary' })).toThrow(/id/);
		expect(bad({ host: 'http://nas2' })).toThrow(/TLS/);
		expect(bad({ host: 'bad host' })).toThrow(/host/);
		expect(bad({ host: '' })).toThrow(/host/);
		expect(bad({ fingerprint: 'abc' })).toThrow(/fingerprint/);
		expect(bad({ readKey: 'short' })).toThrow(/read key/);
		expect(bad({ readKey: 'has space in it 12345' })).toThrow(/read key/);
		expect(bad({ writeKey: 'short' })).toThrow(/write key/);
		expect(bad({ extra: 1 })).toThrow(/Not accepted/);
		expect(() => parseAdd(null)).toThrow(ServersError);
	});
});

describe('parseUpdate', () => {
	it('keeps keys that are left out and removes a write key only with null', () => {
		expect(parseUpdate({ name: 'New', readKey: '', writeKey: '' })).toEqual({ name: 'New' });
		expect(parseUpdate({ writeKey: null })).toEqual({ writeKey: null });
		expect(parseUpdate({ writeKey: KEY, host: 'x.lan' })).toEqual({ writeKey: KEY, host: 'x.lan' });
		expect(() => parseUpdate({ readKey: 'short' })).toThrow(/read key/);
		expect(() => parseUpdate({ id: 'x', color: 1 })).toThrow(/Not accepted/);
	});
});

describe('ServersStore', () => {
	let dir: string;
	let file: string;
	let lines: string[];
	beforeEach(async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'remora-servers-'));
		file = path.join(dir, 'servers.json');
		lines = [];
		setAuditSink((l) => lines.push(l));
	});
	afterEach(async () => {
		setAuditSink((l) => console.log(l));
		await rm(dir, { recursive: true, force: true });
	});

	it('starts empty when there is no file', async () => {
		const s = await ServersStore.open(file);
		expect(s.list()).toEqual([]);
		expect(s.problem).toBeNull();
	});

	it('adds, keeps across a reopen, and the view never has a key', async () => {
		const s = await ServersStore.open(file);
		let changed = 0;
		s.onChange(() => changed++);
		await s.add(actor, add({ writeKey: `${KEY}w` }));
		expect(changed).toBe(1);
		expect(JSON.stringify(s.view())).not.toContain(KEY);
		expect(s.view()).toEqual([{ id: 'office-nas', name: 'Office NAS', host: 'nas2.lan', fingerprint: expect.any(String), hasWriteKey: true }]);
		const again = await ServersStore.open(file);
		expect(again.list()).toHaveLength(1);
		expect(again.list()[0]!.readKey).toBe(KEY);
	});

	it('audits requested then ok, naming the server and never a key', async () => {
		const s = await ServersStore.open(file);
		await s.add(actor, add());
		await s.update(actor, 'office-nas', { name: 'Renamed', readKey: `${KEY}new` });
		await s.remove(actor, 'office-nas');
		const entries = lines.map((l) => JSON.parse(l.slice(l.indexOf('{'))));
		expect(entries.map((e) => e.outcome)).toEqual(['requested', 'ok', 'requested', 'ok', 'requested', 'ok']);
		expect(entries.map((e) => e.target)).toEqual([
			'server office-nas added (nas2.lan, read-only)',
			'server office-nas added (nas2.lan, read-only)',
			'server office-nas: name, read key replaced',
			'server office-nas: name, read key replaced',
			'server office-nas removed',
			'server office-nas removed'
		]);
		expect(lines.join('\n')).not.toContain(KEY);
	});

	it('refuses duplicates, a host that is in use elsewhere and an unknown server', async () => {
		const s = await ServersStore.open(file);
		await s.add(actor, add());
		await expect(s.add(actor, add())).rejects.toThrow(/already a server with the id/);
		await expect(s.add(actor, add({ id: 'other' }))).rejects.toThrow(/already in the list/);
		await expect(s.add(actor, add({ id: 'third', host: 'file03' }), ['FILE03'])).rejects.toThrow(/already in the list/);
		await expect(s.update(actor, 'nope', { name: 'x' })).rejects.toThrow(/no longer/);
		await expect(s.update(actor, 'office-nas', {})).rejects.toThrow(/Nothing to change/);
		await expect(s.remove(actor, 'nope')).rejects.toThrow(/no longer/);
		expect(s.list()).toHaveLength(1);
	});

	it('replaces and removes a write key', async () => {
		const s = await ServersStore.open(file);
		await s.add(actor, add());
		await s.update(actor, 'office-nas', { writeKey: `${KEY}w` });
		expect(s.view()[0]!.hasWriteKey).toBe(true);
		await s.update(actor, 'office-nas', { writeKey: null });
		expect(s.view()[0]!.hasWriteKey).toBe(false);
		expect(lines.some((l) => l.includes('write key removed'))).toBe(true);
	});

	it('refuses a change when the audit log cannot be written, and changes nothing', async () => {
		const s = await ServersStore.open(file);
		const { AuditUnavailable } = await import('./audit.ts');
		setAuditSink(() => {
			throw new AuditUnavailable('disk full');
		});
		await expect(s.add(actor, add())).rejects.toThrow(/Not changed/);
		expect(s.list()).toEqual([]);
	});

	it('says what is wrong with a file it cannot use, and refuses changes until it is fixed', async () => {
		await writeFile(file, '{not json');
		const s = await ServersStore.open(file);
		expect(s.problem).toMatch(/isn't valid/);
		await expect(s.add(actor, add())).rejects.toThrow(/Not changed/);
		await writeFile(file, JSON.stringify({ version: 1, servers: [{ id: 'a1', name: 'A', host: 'a.lan', fingerprint: '', readKey: KEY, writeKey: null }, { id: 'a1', name: 'B', host: 'b.lan', fingerprint: '', readKey: KEY, writeKey: null }] }));
		expect((await ServersStore.open(file)).problem).toMatch(/twice/);
	});

	it('writes the file for its owner only', async () => {
		const s = await ServersStore.open(file);
		await s.add(actor, add());
		expect(JSON.parse(await readFile(file, 'utf8')).version).toBe(1);
		if (process.platform !== 'win32') {
			const { stat } = await import('node:fs/promises');
			expect((await stat(file)).mode & 0o777).toBe(0o600);
		}
	});
});

describe('the main server in the file', () => {
	it('is refused as an id unless the deployment has no server of its own', () => {
		expect(() => add({ id: 'primary' })).toThrow(/id/);
		expect(parseAdd({ name: 'file03', id: 'primary', host: 'file03', fingerprint: FP, readKey: KEY }, true).id).toBe('primary');
		// the name alone never gives the id primary
		expect(() => parseAdd({ name: 'Primary', host: 'file03', fingerprint: FP, readKey: KEY }, true)).toThrow(/id/);
	});
});
