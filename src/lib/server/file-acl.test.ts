import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NFS4_PERMS, NFS4_PRESETS } from '../acl.ts';
import { setAuditSink } from './audit.ts';
import { checkForType, describeAclChange, MAX_ACES, parseAclInput, setAcl, type AclInput } from './file-acl.ts';
import { InputError } from './shares.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const perms = (names: readonly string[]) => Object.fromEntries(NFS4_PERMS.map((p) => [p, names.includes(p)]));
const nfsEntry = (over: Record<string, unknown> = {}) => ({ tag: 'everyone@', type: 'ALLOW', perms: { READ_DATA: true, EXECUTE: true }, flags: { FILE_INHERIT: true, DIRECTORY_INHERIT: true }, ...over });
const posix = (tag: string, r: boolean, w: boolean, x: boolean, extra: Record<string, unknown> = {}) => ({ tag, perms: { READ: r, WRITE: w, EXECUTE: x }, default: false, ...extra });
const posixBase = () => [posix('USER_OBJ', true, true, true), posix('GROUP_OBJ', true, false, true), posix('OTHER', true, false, false)];
const nfsInput = (entries: unknown[], extra: Record<string, unknown> = {}) => ({ path: '/minivault/remora-scratch/kid', acltype: 'NFS4', entries, ...extra });
const posixInput = (entries: unknown[], extra: Record<string, unknown> = {}) => ({ path: '/minivault/remora-scratch', acltype: 'POSIX1E', entries, ...extra });

describe('NFSv4 ACL input', () => {
	it('takes entries with explicit permissions and flags, filling in the ones left out as false', () => {
		const input = parseAclInput(nfsInput([nfsEntry(), nfsEntry({ tag: 'USER', who: 'nfs_user', type: 'DENY' })], { flags: { protected: true } }));
		expect(input.acltype).toBe('NFS4');
		if (input.acltype !== 'NFS4') return;
		expect(input.recursive).toBe(false);
		expect(input.flags).toEqual({ autoinherit: false, protected: true });
		expect(input.entries[0]!.perms.READ_DATA).toBe(true);
		expect(input.entries[0]!.perms.WRITE_DATA).toBe(false);
		expect(Object.keys(input.entries[0]!.perms)).toEqual([...NFS4_PERMS]);
		expect(input.entries[1]).toMatchObject({ tag: 'USER', type: 'DENY', id: null, who: 'nfs_user' });
	});

	it('takes a user or group by id (also as digits) or by name, and only for USER and GROUP entries', () => {
		const e = (over: Record<string, unknown>) => (parseAclInput(nfsInput([nfsEntry(over)])).entries as { id: number | null; who: string | null }[])[0]!;
		expect(e({ tag: 'USER', id: 1001 })).toMatchObject({ id: 1001, who: null });
		expect(e({ tag: 'GROUP', who: '1000' })).toMatchObject({ id: 1000, who: null });
		// What TrueNAS returns has both; the id is what is sent, the name is kept for the log.
		expect(e({ tag: 'USER', id: 0, who: 'root' })).toMatchObject({ id: 0, who: 'root' });
		expect(e({ tag: 'USER', id: 0, who: 'a b;c' })).toMatchObject({ id: 0, who: null });
		expect(e({ tag: 'GROUP', who: 'AD\\media-admins' })).toMatchObject({ id: null, who: 'AD\\media-admins' });
		// AD groups often have spaces, which the plain owner/group fields don't take.
		expect(e({ tag: 'GROUP', who: 'AD\\domain users' })).toMatchObject({ id: null, who: 'AD\\domain users' });
		expect(e({ tag: 'GROUP', id: 100000514, who: 'AD\\domain users' })).toMatchObject({ id: 100000514, who: 'AD\\domain users' });
		for (const bad of ['a  ;b', 'x\ny', '$x']) expect(() => parseAclInput(nfsInput([nfsEntry({ tag: 'USER', who: bad })]))).toThrow(/not a user name/);
		// owner@, group@ and everyone@ never carry a name: TrueNAS shows the owner's name there, but it is not sent back.
		expect(e({ tag: 'owner@', who: 'nfs_user', id: 1000 })).toMatchObject({ id: null, who: null });
		expect(() => parseAclInput(nfsInput([nfsEntry({ tag: 'USER' })]))).toThrow(/needs a user name or id/);
		expect(() => parseAclInput(nfsInput([nfsEntry({ tag: 'GROUP', id: -3 })]))).toThrow(/id is not valid/);
		expect(() => parseAclInput(nfsInput([nfsEntry({ tag: 'USER', who: 'a b;c' })]))).toThrow(/not a user name/);
	});

	it('refuses unknown tags, types, permissions, flags and fields, and non-boolean values', () => {
		for (const bad of [{ tag: 'mask@' }, { type: 'AUDIT' }, { perms: { RUN: true } }, { perms: { READ_DATA: 'yes' } }, { flags: { SUPER: true } }, { zebra: 1 }, { perms: [] }]) {
			expect(() => parseAclInput(nfsInput([nfsEntry(bad)]))).toThrow(InputError);
		}
		expect(() => parseAclInput(nfsInput([nfsEntry()], { flags: { autoinherit: 1 } }))).toThrow(/autoinherit/);
		expect(() => parseAclInput(nfsInput([nfsEntry()], { flags: { defaulted: true } }))).toThrow(/Not accepted in flags/);
	});

	it('refuses "inherit only" and "direct children only" without anything to inherit', () => {
		expect(() => parseAclInput(nfsInput([nfsEntry({ flags: { INHERIT_ONLY: true } })]))).toThrow(/need files or folders/);
		expect(() => parseAclInput(nfsInput([nfsEntry({ flags: { NO_PROPAGATE_INHERIT: true } })]))).toThrow(/need files or folders/);
		expect(() => parseAclInput(nfsInput([nfsEntry({ flags: { INHERIT_ONLY: true, FILE_INHERIT: true } })]))).not.toThrow();
	});

	it('wants between one and a hundred entries', () => {
		expect(() => parseAclInput(nfsInput([]))).toThrow(/at least one entry/);
		expect(() => parseAclInput({ path: '/minivault/a/b', acltype: 'NFS4' })).toThrow(/at least one entry/);
		expect(() => parseAclInput(nfsInput(Array.from({ length: MAX_ACES + 1 }, () => nfsEntry())))).toThrow(/At most/);
		expect(() => parseAclInput(nfsInput(Array.from({ length: MAX_ACES }, () => nfsEntry())))).not.toThrow();
	});
});

describe('POSIX ACL input', () => {
	it('takes the three base entries', () => {
		const input = parseAclInput(posixInput(posixBase()));
		expect(input.acltype).toBe('POSIX1E');
		expect(input.entries).toHaveLength(3);
	});

	it('wants exactly one of each base entry, and a mask whenever a user or group is named', () => {
		expect(() => parseAclInput(posixInput(posixBase().slice(0, 2)))).toThrow(/exactly one OTHER/);
		expect(() => parseAclInput(posixInput([...posixBase(), posix('OTHER', false, false, false)]))).toThrow(/exactly one OTHER/);
		expect(() => parseAclInput(posixInput([...posixBase(), posix('USER', true, false, false, { id: 1001 })]))).toThrow(/MASK/);
		expect(() => parseAclInput(posixInput([...posixBase(), posix('USER', true, false, false, { id: 1001 }), posix('MASK', true, true, true)]))).not.toThrow();
		expect(() => parseAclInput(posixInput([...posixBase(), posix('MASK', true, true, true)]))).toThrow(/no named user or group/);
	});

	it('checks the default entries as a set of their own', () => {
		const defaults = posixBase().map((e) => ({ ...e, default: true }));
		expect(() => parseAclInput(posixInput([...posixBase(), ...defaults]))).not.toThrow();
		expect(() => parseAclInput(posixInput([...posixBase(), ...defaults.slice(0, 2)]))).toThrow(/default entries need exactly one OTHER/);
		expect(() => parseAclInput(posixInput(defaults))).toThrow(/regular entries/);
	});

	it('needs default entries to apply a POSIX ACL to everything inside (TrueNAS refuses otherwise)', () => {
		expect(() => parseAclInput(posixInput(posixBase(), { recursive: true }))).toThrow(/needs default entries/);
		const withDefaults = [...posixBase(), ...posixBase().map((e) => ({ ...e, default: true }))];
		expect(parseAclInput(posixInput(withDefaults, { recursive: true })).recursive).toBe(true);
	});

	it('refuses NFSv4 flags, unknown tags and a missing default marker', () => {
		expect(() => parseAclInput(posixInput(posixBase(), { flags: { protected: true } }))).toThrow(/NFSv4/);
		expect(() => parseAclInput(posixInput([...posixBase(), posix('EVERYONE', true, true, true)]))).toThrow(/tag must be/);
		expect(() => parseAclInput(posixInput([{ tag: 'USER_OBJ', perms: { READ: true } }]))).toThrow(/default must be/);
		expect(() => parseAclInput({ path: '/minivault/a/b', acltype: 'ZFS', entries: posixBase() })).toThrow(/NFS4 or POSIX1E/);
	});
});

describe('what the request may and may not touch', () => {
	it('leaves the root, the pools and system datasets alone, and does not accept stripacl, traverse or an owner', () => {
		for (const path of ['/', '/minivault', '/vault/.system', '/vault/ix-apps/x', '/vault/../etc']) {
			expect(() => parseAclInput({ ...nfsInput([nfsEntry()]), path })).toThrow();
		}
		for (const extra of [{ stripacl: true }, { traverse: true }, { user: 'root' }, { uid: 0 }, { options: {} }]) {
			expect(() => parseAclInput({ ...nfsInput([nfsEntry()]), ...extra })).toThrow(/Not accepted here/);
		}
		expect(() => parseAclInput(nfsInput([nfsEntry()], { recursive: 'yes' }))).toThrow(/recursive/);
	});

	it('only a folder can be recursive, have default entries or hand permissions down', () => {
		const rec = parseAclInput(nfsInput([nfsEntry()], { recursive: true }));
		expect(() => checkForType(rec, 'DIRECTORY')).not.toThrow();
		expect(() => checkForType(rec, 'FILE')).toThrow(/only applies to a folder/);
		expect(() => checkForType(parseAclInput(nfsInput([nfsEntry()])), 'FILE')).toThrow(/Inheritance only exists on folders/);
		const plain = parseAclInput(nfsInput([nfsEntry({ flags: {} })]));
		expect(() => checkForType(plain, 'FILE')).not.toThrow();
		const withDefault = parseAclInput(posixInput([...posixBase(), ...posixBase().map((e) => ({ ...e, default: true }))]));
		expect(() => checkForType(withDefault, 'FILE')).toThrow(/Default entries/);
		expect(() => checkForType(withDefault, 'DIRECTORY')).not.toThrow();
		expect(() => checkForType(plain, 'SYMLINK')).toThrow(/shortcut/);
		expect(() => checkForType(plain, 'OTHER')).toThrow(/Only files and folders/);
	});
});

describe('the audit description', () => {
	it('says what the ACL becomes in one line, without hiding who got what', () => {
		const input = parseAclInput(nfsInput([nfsEntry({ tag: 'owner@', perms: perms(NFS4_PERMS) }), nfsEntry({ tag: 'USER', who: 'kim', type: 'DENY', perms: { WRITE_DATA: true } })], { recursive: true }));
		expect(describeAclChange(input)).toBe('ACL of /minivault/remora-scratch/kid (NFSv4, 2 entries, everything inside): allow owner@ full control; deny user kim custom');
		expect(describeAclChange(parseAclInput(posixInput(posixBase())))).toBe('ACL of /minivault/remora-scratch (POSIX, 3 entries): user_obj rwx; group_obj r-x; other r--');
	});

	it('stays short however many entries there are', () => {
		const input = parseAclInput(nfsInput(Array.from({ length: 60 }, () => nfsEntry())));
		const text = describeAclChange(input);
		expect(text.length).toBeLessThanOrEqual(420);
		expect(text.endsWith('…')).toBe(true);
	});
});

describe('the allowlists', () => {
	it('allows setacl on the write connection only and getacl for reading; never templates or stripping', () => {
		expect(isWriteMethod('filesystem.setacl')).toBe(true);
		expect(isReadMethod('filesystem.setacl')).toBe(false);
		expect(isReadMethod('filesystem.getacl')).toBe(true);
		expect(isWriteMethod('filesystem.getacl')).toBe(false);
	});
});

describe('ACL changes against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: Array<{ method: string; target: string; outcome: string }>;

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('filesystem.setacl', () => 4201);
		conn = new TrueNASConnection({ url: server.url, apiKey: 'write-key', allowInsecureTransport: true, isMethodAllowed: isWriteMethod, allowlistName: 'write', logger: quiet });
		conn.start();
		await conn.waitUntilReady(2000);
		writer = new Writer({ client: conn, authConfigured: true });
		audit = [];
		setAuditSink((l) => audit.push(JSON.parse(l.slice(8))));
	});

	afterEach(async () => {
		await conn.stop();
		await server.close();
		setAuditSink((l) => console.log(l));
	});

	it('sends an NFSv4 ACL as it was arranged: every bit explicit, its own type, no owner, nothing stripped, order kept', async () => {
		const input = parseAclInput(
			nfsInput(
				[
					nfsEntry({ tag: 'USER', who: 'kim', type: 'DENY', perms: { WRITE_DATA: true }, flags: {} }),
					nfsEntry({ tag: 'GROUP', id: 1000, perms: NFS4_PRESETS[1]!.perms, flags: { FILE_INHERIT: true } }),
					nfsEntry({ tag: 'owner@', who: 'nfs_user', perms: NFS4_PRESETS[0]!.perms })
				],
				{ flags: { autoinherit: true }, recursive: true }
			)
		);
		const run = await setAcl(writer, actor, input);
		expect(run.jobId).toBe(4201);
		const sent = server.calls.at(-1)! as { method: string; params: [Record<string, unknown>] };
		expect(sent.method).toBe('filesystem.setacl');
		const p = sent.params[0];
		expect(p.path).toBe('/mnt/minivault/remora-scratch/kid');
		expect(p.acltype).toBe('NFS4');
		expect(p.nfs41_flags).toEqual({ autoinherit: true, protected: false });
		expect(p.options).toEqual({ recursive: true, traverse: false, stripacl: false, canonicalize: false });
		for (const key of ['uid', 'gid', 'user', 'group']) expect(p).not.toHaveProperty(key);
		const dacl = p.dacl as Record<string, unknown>[];
		expect(dacl.map((a) => a.tag)).toEqual(['USER', 'GROUP', 'owner@']);
		expect(dacl[0]).toMatchObject({ tag: 'USER', type: 'DENY', who: 'kim' });
		expect(dacl[0]).not.toHaveProperty('id');
		expect(dacl[1]).toMatchObject({ tag: 'GROUP', id: 1000 });
		expect(dacl[1]).not.toHaveProperty('who');
		expect(dacl[2]).not.toHaveProperty('who');
		expect(dacl[2]).not.toHaveProperty('id');
		expect(Object.keys(dacl[0]!.perms as object)).toEqual([...NFS4_PERMS]);
		expect(Object.keys(dacl[0]!.flags as object)).toHaveLength(5);
		expect(audit.map((e) => e.outcome)).toEqual(['requested', 'started']);
		expect(audit[0]!.target).toMatch(/^ACL of \/minivault\/remora-scratch\/kid \(NFSv4, 3 entries, everything inside\): deny user kim custom; allow group 1000 modify; allow owner@ full control$/);
	});

	it('sends a POSIX ACL without NFSv4 flags', async () => {
		const input = parseAclInput(posixInput([...posixBase(), posix('GROUP', true, false, true, { who: 'nfs_users' }), posix('MASK', true, true, true)]));
		await setAcl(writer, actor, input);
		const p = (server.calls.at(-1)! as unknown as { params: [Record<string, unknown>] }).params[0];
		expect(p.acltype).toBe('POSIX1E');
		expect(p).not.toHaveProperty('nfs41_flags');
		const dacl = p.dacl as Record<string, unknown>[];
		expect(dacl[3]).toMatchObject({ tag: 'GROUP', who: 'nfs_users', default: false, perms: { READ: true, WRITE: false, EXECUTE: true } });
		expect(dacl[0]).not.toHaveProperty('id');
	});

	it('records a TrueNAS refusal as failed', async () => {
		server.handlers.set('filesystem.setacl', () => {
			throw Object.assign(new Error('Not authorized'), { code: -32001 });
		});
		const input = parseAclInput(posixInput(posixBase())) satisfies AclInput;
		await expect(setAcl(writer, actor, input)).rejects.toThrow();
		expect(audit.map((e) => e.outcome)).toEqual(['requested', 'failed']);
	});

	it('is refused outright when the audit log can not be written', async () => {
		setAuditSink(() => {
			throw new Error('disk full');
		});
		await expect(setAcl(writer, actor, parseAclInput(posixInput(posixBase())))).rejects.toThrow();
		expect(server.calls.some((c) => c.method === 'filesystem.setacl')).toBe(false);
	});
});
