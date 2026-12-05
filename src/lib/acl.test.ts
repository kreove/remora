import { describe, expect, it } from 'vitest';
import { describeAce, NFS4_PERMS, NFS4_PRESETS, normalizeAcl, permsLabel, type Nfs4Ace } from './acl.ts';

const perms = (names: readonly string[]) => Object.fromEntries(NFS4_PERMS.map((p) => [p, names.includes(p)]));
const flags = (names: readonly string[]) =>
	Object.fromEntries(['FILE_INHERIT', 'DIRECTORY_INHERIT', 'NO_PROPAGATE_INHERIT', 'INHERIT_ONLY', 'INHERITED'].map((f) => [f, names.includes(f)]));

// The shape TrueNAS 25.10 returns for filesystem.getacl with simplified: false (recorded from file03).
const nfs4 = {
	acltype: 'NFS4',
	trivial: false,
	aclflags: { autoinherit: false, protected: false, defaulted: false },
	acl: [
		{ tag: 'owner@', type: 'ALLOW', perms: perms(NFS4_PERMS), flags: flags(['FILE_INHERIT', 'DIRECTORY_INHERIT']), id: -1, who: 'nfs_user' },
		{ tag: 'everyone@', type: 'ALLOW', perms: perms(NFS4_PERMS.filter((p) => p !== 'WRITE_ACL' && p !== 'WRITE_OWNER')), flags: flags(['FILE_INHERIT', 'DIRECTORY_INHERIT']), id: -1, who: null },
		{ tag: 'USER', type: 'DENY', perms: perms(['WRITE_DATA']), flags: flags([]), id: 1001, who: 'kim' }
	]
};

describe('normalizeAcl', () => {
	it('reads an NFSv4 ACL: every permission and flag explicit, ids -1 become null', () => {
		const doc = normalizeAcl(nfs4);
		expect(doc.acltype).toBe('NFS4');
		if (doc.acltype !== 'NFS4') return;
		expect(doc.entries).toHaveLength(3);
		expect(doc.entries[0]).toMatchObject({ tag: 'owner@', type: 'ALLOW', id: null, who: 'nfs_user' });
		expect(Object.keys(doc.entries[0]!.perms)).toEqual([...NFS4_PERMS]);
		expect(doc.entries[0]!.flags).toEqual({ FILE_INHERIT: true, DIRECTORY_INHERIT: true, NO_PROPAGATE_INHERIT: false, INHERIT_ONLY: false, INHERITED: false });
		expect(doc.entries[2]).toMatchObject({ tag: 'USER', type: 'DENY', id: 1001, who: 'kim' });
		expect(doc.flags).toEqual({ autoinherit: false, protected: false });
		expect(doc.trivial).toBe(false);
	});

	it('reads a POSIX ACL with default entries', () => {
		const doc = normalizeAcl({
			acltype: 'POSIX1E',
			trivial: true,
			acl: [
				{ tag: 'USER_OBJ', perms: { READ: true, WRITE: true, EXECUTE: true }, default: false, id: -1, who: null },
				{ tag: 'GROUP', perms: { READ: true, WRITE: false, EXECUTE: true }, default: true, id: 1000, who: 'nfs_users' }
			]
		});
		expect(doc).toEqual({
			acltype: 'POSIX1E',
			trivial: true,
			entries: [
				{ tag: 'USER_OBJ', id: null, who: null, perms: { READ: true, WRITE: true, EXECUTE: true }, default: false },
				{ tag: 'GROUP', id: 1000, who: 'nfs_users', perms: { READ: true, WRITE: false, EXECUTE: true }, default: true }
			]
		});
	});

	it('says DISABLED for a dataset without ACLs and for anything it does not understand, and skips unknown entries', () => {
		expect(normalizeAcl({ acltype: 'DISABLED', acl: null })).toEqual({ acltype: 'DISABLED' });
		expect(normalizeAcl(null)).toEqual({ acltype: 'DISABLED' });
		const doc = normalizeAcl({ acltype: 'NFS4', acl: [{ tag: 'mask@' }, nfs4.acl[0]] });
		expect(doc.acltype === 'NFS4' && doc.entries).toHaveLength(1);
	});
});

describe('permission presets', () => {
	it('names the levels TrueNAS shows, and "Custom" for anything else', () => {
		expect(permsLabel(NFS4_PRESETS[0]!.perms)).toBe('Full control');
		// What file03 shows for "MODIFY": everything but WRITE_ACL and WRITE_OWNER.
		expect(permsLabel(perms(NFS4_PERMS.filter((p) => p !== 'WRITE_ACL' && p !== 'WRITE_OWNER')) as Nfs4Ace['perms'])).toBe('Modify');
		expect(permsLabel(perms([]) as Nfs4Ace['perms'])).toBe('None');
		expect(permsLabel(perms(['READ_DATA', 'WRITE_DATA']) as Nfs4Ace['perms'])).toBe('Custom');
	});

	it('are all different from each other', () => {
		const labels = NFS4_PRESETS.map((p) => permsLabel(p.perms));
		expect(new Set(labels).size).toBe(NFS4_PRESETS.length);
	});
});

describe('describeAce', () => {
	it('puts an entry in one line', () => {
		const doc = normalizeAcl(nfs4);
		if (doc.acltype !== 'NFS4') throw new Error('expected NFSv4');
		expect(doc.entries.map(describeAce)).toEqual(['allow owner@ full control', 'allow everyone@ modify', 'deny user kim (1001) custom']);
		expect(describeAce({ tag: 'USER', id: 0, who: 'root', perms: { READ: true, WRITE: false, EXECUTE: true }, default: false })).toBe('user root (0) r-x');
		expect(describeAce({ tag: 'GROUP', id: 1000, who: null, perms: { READ: true, WRITE: false, EXECUTE: true }, default: true })).toBe('default group 1000 r-x');
	});
});
