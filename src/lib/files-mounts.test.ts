import { describe, expect, it } from 'vitest';
import { mountSnippet, volumeName } from './files-mounts.ts';

describe('volumeName', () => {
	it('is a valid Kubernetes name', () => {
		expect(volumeName('file02', 'tank')).toBe('files-file02-tank');
		expect(volumeName('file02-ad-doman-dk', 'Big_Pool 2')).toBe('files-file02-ad-doman-dk-big-pool-2');
		expect(volumeName('a', 'x'.repeat(100))).toHaveLength(63);
		expect(volumeName('a', 'x'.repeat(100))).not.toMatch(/-$/);
	});
});

describe('mountSnippet', () => {
	it('writes a volume and a mount for each pool, under the root of that server', () => {
		const text = mountSnippet({ serverId: 'file02', host: 'file02.example.test', root: '/files-file02', pools: ['tank', 'archive'] });
		expect(text).toContain('- name: files-file02-archive\n          nfs:\n            server: file02.example.test\n            path: /mnt/archive');
		expect(text).toContain('- name: files-file02-tank\n              mountPath: /files-file02/tank');
		expect(text.indexOf('archive')).toBeLessThan(text.indexOf('tank'));
		expect(text).toMatch(/volumes:/);
		expect(text).toMatch(/volumeMounts:/);
	});
	it('says so when there are no pools', () => {
		expect(mountSnippet({ serverId: 'x', host: 'h', root: '/files-x', pools: [] })).toMatch(/no pools/);
	});
});
