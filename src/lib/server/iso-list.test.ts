import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { joinIsos, toIsoRead } from './iso-list.ts';
import { SettingsError, SettingsStore } from './settings.ts';
import { isIsoName, isoFolderProblem } from '../iso-folder.ts';

const actor = { id: 'oid-1', name: 'Kim' };

describe('iso folder rules', () => {
	it('accepts a folder below a pool and refuses the rest', () => {
		expect(isoFolderProblem('/mnt/tank/iso')).toBeNull();
		expect(isoFolderProblem('/mnt')).toMatch(/inside a pool/);
		expect(isoFolderProblem('/etc')).toMatch(/under \/mnt/);
		expect(isoFolderProblem('/mnt/tank/../x')).not.toBeNull();
		expect(isoFolderProblem('/mnt/tank/.hidden')).not.toBeNull();
	});
	it('recognises .iso names only', () => {
		expect(isIsoName('debian.iso')).toBe(true);
		expect(isIsoName('Win11.ISO')).toBe(true);
		expect(isIsoName('notes.txt')).toBe(false);
		expect(isIsoName('.hidden.iso')).toBe(false);
		expect(isIsoName('a/b.iso')).toBe(false);
	});
});

describe('listing', () => {
	it('keeps .iso files and visible folders, and builds paths from the folder asked for', () => {
		const rows = [
			{ name: 'debian.iso', type: 'FILE', size: 700, path: '/etc/shadow' },
			{ name: 'readme.txt', type: 'FILE', size: 1 },
			{ name: 'win', type: 'DIRECTORY' },
			{ name: '.snapshots', type: 'DIRECTORY' },
			{ name: 'ix-x', type: 'DIRECTORY' },
			{ name: 'evil/../x.iso', type: 'FILE', size: 1 }
		];
		const r = toIsoRead('/mnt/tank/iso', '', rows);
		expect(r.files).toEqual([{ name: 'debian.iso', path: '/mnt/tank/iso/debian.iso', size: 700, folder: '' }]);
		expect(r.folders).toEqual(['win']);
		expect(toIsoRead('/mnt/tank/iso', '', 'nope')).toEqual({ files: [], folders: [] });
	});
	it('puts the folder itself first, then sub-folders, and caps the list', () => {
		const f = (folder: string, name: string) => ({ name, path: `/p/${folder}/${name}`, size: null, folder });
		const { isos, truncated } = joinIsos([[f('', 'b.iso'), f('', 'a.iso')], [f('win', 'w.iso')], [f('linux', 'l.iso')]]);
		expect(isos.map((i) => i.name)).toEqual(['a.iso', 'b.iso', 'l.iso', 'w.iso']);
		expect(truncated).toBe(false);
		expect(joinIsos([Array.from({ length: 501 }, (_, i) => f('', `${i}.iso`))]).truncated).toBe(true);
	});
});

describe('the ISO folder setting', () => {
	let dir: string;
	let file: string;
	let audit: string[];
	beforeEach(async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'remora-iso-'));
		file = path.join(dir, 'settings.json');
		audit = [];
		setAuditSink((l) => audit.push(l));
	});
	afterEach(async () => {
		setAuditSink((l) => console.log(l));
		await rm(dir, { recursive: true, force: true });
	});

	it('is saved next to the writable list, audited, and survives a restart', async () => {
		const s = await SettingsStore.open(file, 'minivault/remora-scratch');
		expect(s.isoFolder).toBeNull();
		await s.setIsoFolder(actor, '/mnt/tank/iso');
		expect(s.isoFolder).toBe('/mnt/tank/iso');
		expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, writable: [{ dataset: 'minivault/remora-scratch', children: false }], isoFolder: '/mnt/tank/iso' });
		expect(audit.map((l) => JSON.parse(l.slice(8)))).toMatchObject([
			{ action: 'change the ISO folder', target: 'ISO folder: /mnt/tank/iso', outcome: 'requested' },
			{ outcome: 'ok' }
		]);
		expect((await SettingsStore.open(file, undefined)).isoFolder).toBe('/mnt/tank/iso');
		await s.setWritable(actor, []);
		expect((await SettingsStore.open(file, undefined)).isoFolder).toBe('/mnt/tank/iso');
		await s.setIsoFolder(actor, null);
		expect(JSON.parse(await readFile(file, 'utf8')).isoFolder).toBeUndefined();
	});
	it('refuses a folder outside /mnt', async () => {
		const s = await SettingsStore.open(file, undefined);
		await expect(s.setIsoFolder(actor, '/etc')).rejects.toBeInstanceOf(SettingsError);
		expect(s.isoFolder).toBeNull();
	});
	it('ignores a bad saved folder', async () => {
		await SettingsStore.open(file, undefined);
		const { writeFile } = await import('node:fs/promises');
		await writeFile(file, JSON.stringify({ version: 1, writable: [], isoFolder: '/etc' }));
		expect((await SettingsStore.open(file, undefined)).isoFolder).toBeNull();
	});
});
