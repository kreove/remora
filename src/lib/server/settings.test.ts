import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { describeWritableChange, SettingsError, SettingsStore } from './settings.ts';

const actor = { id: 'oid-1', name: 'Kim' };

describe('settings store', () => {
	let dir: string;
	let file: string;
	let audit: string[];
	let logs: string[];

	beforeEach(async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'remora-settings-'));
		file = path.join(dir, 'sub', 'settings.json');
		audit = [];
		logs = [];
		setAuditSink((l) => audit.push(l));
	});
	afterEach(async () => {
		setAuditSink((l) => console.log(l));
		await rm(dir, { recursive: true, force: true });
	});

	it('starts from the seed on the first start and writes the file', async () => {
		const s = await SettingsStore.open(file, 'minivault/remora-scratch,vault/media*', (m) => logs.push(m));
		expect(s.writable).toEqual([
			{ dataset: 'minivault/remora-scratch', children: false },
			{ dataset: 'vault/media', children: true }
		]);
		expect(s.problem).toBeNull();
		expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, writable: s.writable });
	});

	it('ignores the seed once the file exists', async () => {
		await SettingsStore.open(file, 'minivault/downloads');
		const again = await SettingsStore.open(file, 'vault/media*');
		expect(again.writable).toEqual([{ dataset: 'minivault/downloads', children: false }]);
	});

	it('starts with nothing writable on a bad seed, and says so', async () => {
		const s = await SettingsStore.open(file, 'vault', (m) => logs.push(m));
		expect(s.writable).toEqual([]);
		expect(logs.join('\n')).toMatch(/SEED is not usable/);
	});

	it('treats an unreadable or invalid file as nothing writable, leaves it alone and refuses changes', async () => {
		await SettingsStore.open(file, undefined);
		await writeFile(file, '{ not json');
		const s = await SettingsStore.open(file, 'vault/media*', (m) => logs.push(m));
		expect(s.writable).toEqual([]);
		expect(s.problem).toMatch(/isn't valid/);
		expect(await readFile(file, 'utf8')).toBe('{ not json');
		await expect(s.setWritable(actor, [{ dataset: 'vault/media', children: true }])).rejects.toThrow(SettingsError);
		await writeFile(file, JSON.stringify({ version: 2, writable: [] }));
		expect((await SettingsStore.open(file, undefined)).problem).toMatch(/unknown version/);
		await writeFile(file, JSON.stringify({ version: 1, writable: [{ dataset: 'vault', children: true }] }));
		expect((await SettingsStore.open(file, undefined)).problem).toMatch(/pool itself/);
	});

	it('changes the list, audits requested then ok, and survives a reopen', async () => {
		const s = await SettingsStore.open(file, 'minivault/downloads');
		await s.setWritable(actor, [
			{ dataset: 'minivault/downloads', children: true },
			{ dataset: 'vault/media', children: false }
		]);
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok']);
		expect(audit.at(-1)).toContain('"method":"remora.settings"');
		expect(audit.at(-1)).toContain('changed minivault/downloads (with the datasets below), added vault/media');
		expect((await SettingsStore.open(file, undefined)).writable).toEqual(s.writable);
		expect(s.writable).toHaveLength(2);
	});

	it('puts the server on the audit entries of a server other than the primary, and leaves it off for the primary', async () => {
		const other = await SettingsStore.open(path.join(dir, 'other.json'), undefined, undefined, 'file02');
		await other.setWritable(actor, [{ dataset: 'tank/media', children: false }]);
		expect(audit.map((l) => JSON.parse(l.slice(8)).server)).toEqual(['file02', 'file02']);
		audit.length = 0;
		const first = await SettingsStore.open(file, undefined);
		await first.setWritable(actor, [{ dataset: 'vault/media', children: false }]);
		expect(audit.join(' | ')).not.toContain('"server"');
	});

	it('does not change anything when the audit entry cannot be written', async () => {
		const s = await SettingsStore.open(file, 'minivault/downloads');
		setAuditSink(() => {
			throw new Error('disk full');
		});
		await expect(s.setWritable(actor, [])).rejects.toThrow();
		expect(s.writable).toHaveLength(1);
		expect((await SettingsStore.open(file, undefined)).writable).toHaveLength(1);
	});

	it('handles changes one after another', async () => {
		const s = await SettingsStore.open(file, undefined);
		await Promise.all([
			s.setWritable(actor, [{ dataset: 'vault/media', children: true }]),
			s.setWritable(actor, [{ dataset: 'vault/media', children: true }, { dataset: 'minivault/downloads', children: false }])
		]);
		expect(s.writable).toHaveLength(2);
		expect(JSON.parse(await readFile(file, 'utf8')).writable).toHaveLength(2);
	});
});

describe('describeWritableChange', () => {
	it('names what changed', () => {
		const a = [{ dataset: 'a/b', children: false }, { dataset: 'a/c', children: true }];
		expect(describeWritableChange(a, [{ dataset: 'a/b', children: false }])).toBe('writable datasets: removed a/c');
		expect(describeWritableChange(a, a)).toBe('writable datasets: no change');
		expect(describeWritableChange([], [{ dataset: 'a/b', children: true }])).toBe('writable datasets: added a/b (with the datasets below)');
	});
});
