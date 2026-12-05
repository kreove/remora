import { describe, expect, it } from 'vitest';
import { volumeName, volumeSnippet } from './files-access.ts';

describe('volumeName', () => {
	it('makes a Kubernetes volume name from the dataset', () => {
		expect(volumeName('minivault/remora-scratch')).toBe('nfs-minivault-remora-scratch');
		expect(volumeName('minivault/Container_Data/arr.stack')).toBe('nfs-minivault-container-data-arr-stack');
		expect(volumeName('vault')).toBe('nfs-vault');
	});

	it('stays within 63 characters without a trailing dash', () => {
		const name = volumeName(`vault/${'a'.repeat(40)}/${'b'.repeat(40)}`);
		expect(name.length).toBeLessThanOrEqual(63);
		expect(name).toMatch(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/);
	});
});

describe('volumeSnippet', () => {
	it('matches the style of the Deployment: a read-only mount and a read-only nfs volume', () => {
		expect(volumeSnippet('minivault/new-data', '10.2.110.23')).toBe(
			[
				'# containers[0].volumeMounts',
				'- name: nfs-minivault-new-data',
				'  mountPath: /files/minivault/new-data',
				'  readOnly: true',
				'# volumes',
				'- name: nfs-minivault-new-data',
				'  nfs:',
				'    server: 10.2.110.23',
				'    path: /mnt/minivault/new-data',
				'    readOnly: true'
			].join('\n')
		);
	});

	it('can leave read-only off', () => {
		expect(volumeSnippet('minivault/x', 's', false)).not.toContain('readOnly');
	});
});
