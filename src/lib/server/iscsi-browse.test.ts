import { describe, expect, it } from 'vitest';
import { folderFilters, folderOptions, toBrowse } from './iscsi-browse.ts';
import { READ_METHODS, isWriteMethod } from './truenas/allowlist.ts';

describe('toBrowse', () => {
	const rows = [
		{ name: 'zeta', path: '/mnt/tank/zeta', type: 'DIRECTORY', is_mountpoint: false },
		{ name: 'alpha', path: '/mnt/tank/alpha', type: 'DIRECTORY', is_mountpoint: true },
		{ name: 'disk.img', path: '/mnt/tank/disk.img', type: 'FILE' },
		{ name: '.system', path: '/mnt/tank/.system', type: 'DIRECTORY' },
		{ name: 'ix-applications', path: '/mnt/tank/ix-applications', type: 'DIRECTORY' },
		{ name: 'a/b', type: 'DIRECTORY' },
		{ name: '', type: 'DIRECTORY' },
		null,
		{ name: 'beta2', type: 'DIRECTORY' },
		{ name: 'beta10', type: 'DIRECTORY' }
	];

	it('keeps only plain directories, sorted, with paths built from the folder asked for', () => {
		const r = toBrowse('/mnt/tank', rows);
		expect(r.folders.map((f) => f.name)).toEqual(['alpha', 'beta2', 'beta10', 'zeta']);
		expect(r.folders[0]).toEqual({ name: 'alpha', path: '/mnt/tank/alpha', dataset: true });
		expect(r.truncated).toBe(false);
	});

	it('ignores the path TrueNAS echoes', () => {
		expect(toBrowse('/mnt/tank', [{ name: 'x', path: '/etc', type: 'DIRECTORY' }]).folders[0]!.path).toBe('/mnt/tank/x');
	});

	it('says when the list was cut and copes with junk', () => {
		const many = Array.from({ length: 501 }, (_, i) => ({ name: `d${String(i).padStart(3, '0')}`, type: 'DIRECTORY' }));
		const r = toBrowse('/mnt', many);
		expect(r.folders).toHaveLength(500);
		expect(r.truncated).toBe(true);
		expect(toBrowse('/mnt', 'nope').folders).toEqual([]);
	});
});

describe('what is asked of TrueNAS', () => {
	it('asks for directories only, with no file names or sizes selected', () => {
		expect(folderFilters()).toEqual([['type', '=', 'DIRECTORY']]);
		expect(folderOptions().select).toEqual(['name', 'path', 'type', 'is_mountpoint']);
	});

	it('lists a folder on the read connection only', () => {
		expect(READ_METHODS.has('filesystem.listdir')).toBe(true);
		expect(isWriteMethod('filesystem.listdir')).toBe(false);
		expect(isWriteMethod('filesystem.mkdir')).toBe(false);
	});
});
