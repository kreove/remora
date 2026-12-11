import { describe, expect, it } from 'vitest';
import { chapSecretProblem, chapUserProblem, extentNameProblem, extentPathProblem, initiatorEntryProblem, iqnOf, lunIdProblem, targetNameProblem, textProblem } from './iscsi.ts';

describe('names', () => {
	it('takes IQN-safe target names only', () => {
		for (const ok of ['vmware-ds1', 'a', 'esx.cluster:ds-01', '0day']) expect(targetNameProblem(ok), ok).toBeNull();
		for (const bad of ['', 'VMware', 'has space', '-start', '.dot', 'under_score', 'x'.repeat(121), 'ü']) expect(targetNameProblem(bad), bad).not.toBeNull();
	});

	it('takes extent names with letters, digits and a few separators', () => {
		for (const ok of ['vm-store_1', 'Datastore.A', 'x']) expect(extentNameProblem(ok), ok).toBeNull();
		for (const bad of ['', '_x', 'a b', 'x'.repeat(65), 'a/b']) expect(extentNameProblem(bad), bad).not.toBeNull();
	});

	it('keeps control characters and long text out of comments', () => {
		expect(textProblem('fine', 10)).toBeNull();
		expect(textProblem('x'.repeat(11), 10)).toMatch(/At most 10/);
		expect(textProblem('a\nb', 10)).toMatch(/control/);
	});
});

describe('CHAP', () => {
	it('wants a secret of 12 to 16 characters without spaces', () => {
		expect(chapSecretProblem('a'.repeat(12))).toBeNull();
		expect(chapSecretProblem('a'.repeat(16))).toBeNull();
		expect(chapSecretProblem('a'.repeat(11))).toMatch(/12 to 16/);
		expect(chapSecretProblem('a'.repeat(17))).toMatch(/12 to 16/);
		expect(chapSecretProblem('has a space 123')).toMatch(/spaces/);
	});

	it('wants a user without spaces', () => {
		expect(chapUserProblem('esx1')).toBeNull();
		expect(chapUserProblem('')).not.toBeNull();
		expect(chapUserProblem('a b')).not.toBeNull();
		expect(chapUserProblem('u'.repeat(65))).not.toBeNull();
	});
});

describe('initiators, LUN numbers and paths', () => {
	it('takes an IQN, an address, a network or a host name', () => {
		for (const ok of ['iqn.1998-01.com.vmware:esx1-12345', '10.2.110.0/24', '10.2.110.5', 'host.example.com', 'fe80::1']) expect(initiatorEntryProblem(ok), ok).toBeNull();
		for (const bad of ['', 'two words', ' x', '$(x)', 'a;b']) expect(initiatorEntryProblem(bad), bad).not.toBeNull();
	});

	it('limits LUN numbers to 0-1023', () => {
		expect(lunIdProblem(0)).toBeNull();
		expect(lunIdProblem(1023)).toBeNull();
		expect(lunIdProblem(1024)).not.toBeNull();
		expect(lunIdProblem(-1)).not.toBeNull();
		expect(lunIdProblem(1.5)).not.toBeNull();
	});

	it('keeps a file extent inside a dataset under /mnt', () => {
		expect(extentPathProblem('/mnt/tank/iscsi/disk1.img')).toBeNull();
		for (const bad of ['/etc/passwd', '/mnt/tank', '/mnt/tank/', '/mnt/tank/../etc/x', '/mnt/tank/./x/y', '/mnt/tank/ix-apps/x', '/mnt/tank/.system/x', '/mnt/tank/dir/', 'relative/path']) expect(extentPathProblem(bad), bad).not.toBeNull();
	});
});

describe('iqnOf', () => {
	it('joins the base name and the name', () => {
		expect(iqnOf('iqn.2005-10.org.freenas.ctl', 'ds1')).toBe('iqn.2005-10.org.freenas.ctl:ds1');
		expect(iqnOf(null, 'ds1')).toBe('ds1');
	});
});

describe('the folder picker', () => {
	it('lists /mnt and plain folders below it, nothing else', async () => {
		const { browsePathProblem, parentOf } = await import('./iscsi.ts');
		for (const ok of ['/mnt', '/mnt/tank', '/mnt/tank/iscsi/vm one']) expect(browsePathProblem(ok), ok).toBeNull();
		for (const bad of ['/', '/etc', '/mnt/', '/mntx', '/mnt/tank/..', '/mnt/tank/./x', '/mnt//tank', '/mnt/tank/.system', '/mnt/tank/ix-apps', '/mnt/tank/.hidden/x', '/mnt/tank\\x','/mnt/tank\u0000'])
			expect(browsePathProblem(bad), bad).not.toBeNull();
		expect(browsePathProblem('/mnt/' + 'a/'.repeat(20) + 'b')).toMatch(/too deep/);
		expect(parentOf('/mnt/tank/iscsi')).toBe('/mnt/tank');
		expect(parentOf('/mnt/tank')).toBe('/mnt');
		expect(parentOf('/mnt')).toBeNull();
	});
});
