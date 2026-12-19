import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { InputError } from './shares.ts';
import { parseShareAclInput, runShareAcl, shareAclBlocked, toShareAcl, type ShareAclFacts } from './smb-acl.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import { describeEntries, locksEveryoneOut, whoKey, whoLabel, type ShareAclEntry } from '../smb-acl.ts';

// The answer 27.0.0 gave on file02 and file03 (2026-12-20): one entry, Everyone, FULL.
const everyoneRaw = { ae_perm: 'FULL', ae_type: 'ALLOWED', ae_who_sid: 'S-1-1-0', ae_who_id: null, ae_who_str: 'everyone@' };
const answer = (list: unknown[] = [everyoneRaw]) => ({ share_name: 'test', share_acl: list });

const everyone: ShareAclEntry = { perm: 'FULL', type: 'ALLOWED', who: { sid: 'S-1-1-0', id: null, name: 'everyone@' } };
const bobSid = 'S-1-5-21-1-2-3-1105';
const bob: ShareAclEntry = { perm: 'READ', type: 'ALLOWED', who: { sid: bobSid, id: { type: 'USER', id: 3001 }, name: 'AD\\bob' } };

const facts = (over: Partial<ShareAclFacts> = {}): ShareAclFacts => ({
	shareNames: ['test', 'media'],
	current: [everyone],
	users: [
		{ name: 'bob', uid: 3001, local: false, smb: false },
		{ name: 'alice', uid: 3002, local: true, smb: true },
		{ name: 'nfs_user', uid: 1000, local: true, smb: false }
	],
	groups: [
		{ name: 'AD\\staff', gid: 4001, local: false, smb: false },
		{ name: 'nfs_users', gid: 1000, local: true, smb: false }
	],
	...over
});
const body = (over: Record<string, unknown> = {}) => ({ share: 'test', entries: [{ perm: 'FULL', type: 'ALLOWED', who: { sid: 'S-1-1-0' } }], ...over });

describe('toShareAcl', () => {
	it('reads the answer as TrueNAS gave it', () => {
		expect(toShareAcl(answer())).toEqual([everyone]);
		expect(toShareAcl(answer([{ ae_perm: 'READ', ae_type: 'DENIED', ae_who_id: { id_type: 'GROUP', id: 7 }, ae_who_sid: null, ae_who_str: null }]))).toEqual([
			{ perm: 'READ', type: 'DENIED', who: { sid: null, id: { type: 'GROUP', id: 7 }, name: null } }
		]);
	});
	it('keeps CUSTOM so the dialog can say it has to be replaced', () => {
		expect(toShareAcl(answer([{ ...everyoneRaw, ae_perm: 'CUSTOM' }]))![0]!.perm).toBe('CUSTOM');
	});
	it('is null when there is no list or an entry is not understood (nothing is decided on it)', () => {
		expect(toShareAcl({})).toBeNull();
		expect(toShareAcl(null)).toBeNull();
		expect(toShareAcl(answer([{ ...everyoneRaw, ae_perm: 'ALL' }]))).toBeNull();
		expect(toShareAcl(answer([{ ...everyoneRaw, ae_type: 'MAYBE' }]))).toBeNull();
	});
});

describe('labels and keys', () => {
	it('names Everyone and a well-known SID, falls back to the SID or the numeric id', () => {
		expect(whoLabel(everyone.who)).toBe('Everyone');
		expect(whoLabel(bob.who)).toBe('AD\\bob');
		expect(whoLabel({ sid: 'S-1-5-21-9-9-9-500', id: null, name: null })).toBe('S-1-5-21-9-9-9-500');
		expect(whoLabel({ sid: null, id: { type: 'GROUP', id: 12 }, name: null })).toBe('group 12');
		expect(whoKey(bob.who)).toBe(`sid:${bobSid}`);
		expect(whoKey({ sid: null, id: { type: 'USER', id: 5 }, name: 'x' })).toBe('USER:5');
	});
	it('knows a list that lets nobody in', () => {
		expect(locksEveryoneOut([{ type: 'ALLOWED', who: { sid: 'S-1-1-0' } }])).toBe(false);
		expect(locksEveryoneOut([{ type: 'DENIED', who: { sid: 'S-1-1-0' } }, { type: 'ALLOWED', who: { sid: bobSid } }])).toBe(true);
		expect(locksEveryoneOut([{ type: 'DENIED', who: { user: 'bob' } }])).toBe(true);
		expect(locksEveryoneOut([{ type: 'DENIED', who: { user: 'bob' } }, { type: 'ALLOWED', who: { group: 'staff' } }])).toBe(false);
	});
	it('cuts a long audit description', () => {
		const long = describeEntries(Array.from({ length: 50 }, (_, i) => ({ perm: 'FULL', type: 'ALLOWED', who: `a-rather-long-name-${i}` })));
		expect(long.length).toBeLessThanOrEqual(420);
		expect(describeEntries([{ perm: 'READ', type: 'DENIED', who: 'bob' }])).toBe('deny READ bob');
	});
});

describe('parseShareAclInput', () => {
	it('takes exactly the documented keys, in the body, in an entry and in a principal', () => {
		expect(parseShareAclInput(body())).toEqual({ share: 'test', entries: [{ perm: 'FULL', type: 'ALLOWED', who: { sid: 'S-1-1-0' } }], acceptNoAccess: false });
		expect(() => parseShareAclInput(body({ force: true }))).toThrow(/Not accepted here: force/);
		expect(() => parseShareAclInput(body({ entries: [{ perm: 'FULL', type: 'ALLOWED', who: { sid: 'S-1-1-0' }, extra: 1 }] }))).toThrow(/Not accepted here: extra/);
		expect(() => parseShareAclInput(body({ entries: [{ perm: 'FULL', type: 'ALLOWED', who: { sid: 'S-1-1-0', user: 'bob' } }] }))).toThrow(/exactly one way/);
		expect(() => parseShareAclInput(body({ entries: [{ perm: 'FULL', type: 'ALLOWED', who: { uid: 5 } }] }))).toThrow(/Not accepted here: uid/);
		// a plain name (ae_who_str) is never sent: TrueNAS 27 fails on it
		expect(() => parseShareAclInput(body({ entries: [{ perm: 'FULL', type: 'ALLOWED', who: { name: 'bob' } }] }))).toThrow(/Not accepted here: name/);
	});
	it('never takes CUSTOM, an unknown level or type', () => {
		for (const perm of ['CUSTOM', 'ALL', '', 5]) expect(() => parseShareAclInput(body({ entries: [{ perm, type: 'ALLOWED', who: { sid: 'S-1-1-0' } }] })), String(perm)).toThrow(InputError);
		expect(() => parseShareAclInput(body({ entries: [{ perm: 'READ', type: 'MAYBE', who: { sid: 'S-1-1-0' } }] }))).toThrow(/Allow or Deny/);
	});
	it('checks a SID, a numeric id and a name', () => {
		const one = (who: unknown) => body({ entries: [{ perm: 'READ', type: 'ALLOWED', who }] });
		expect(() => parseShareAclInput(one({ sid: 'bob' }))).toThrow(/security identifier/);
		expect(() => parseShareAclInput(one({ id: { type: 'USER', id: -1 } }))).toThrow(/numeric id/);
		expect(() => parseShareAclInput(one({ id: { type: 'ROOT', id: 1 } }))).toThrow(/numeric id/);
		expect(() => parseShareAclInput(one({ user: '' }))).toThrow(/Give a user or group name/);
		expect(() => parseShareAclInput(one({ group: 'a\u0000b' }))).toThrow(/control characters/);
		expect(parseShareAclInput(one({ id: { type: 'GROUP', id: 12 } })).entries[0]!.who).toEqual({ id: { type: 'GROUP', id: 12 } });
	});
	it('limits the list and wants the ticks to be booleans', () => {
		const many = Array.from({ length: 51 }, () => ({ perm: 'READ', type: 'ALLOWED', who: { sid: 'S-1-1-0' } }));
		expect(() => parseShareAclInput(body({ entries: many }))).toThrow(/at most 50/);
		expect(() => parseShareAclInput(body({ entries: 'x' }))).toThrow(/list/);
		expect(() => parseShareAclInput(body({ acceptNoAccess: 'yes' }))).toThrow(/true or false/);
		expect(() => parseShareAclInput(body({ share: '' }))).toThrow(/Pick the share/);
	});
});

describe('shareAclBlocked', () => {
	const add = (who: unknown, perm = 'READ', type = 'ALLOWED') => ({ perm, type, who });
	const keepEveryone = add({ sid: 'S-1-1-0' }, 'FULL');
	it('allows a change that adds someone by name', () => {
		const input = parseShareAclInput(body({ entries: [keepEveryone, add({ user: 'bob' }, 'READ', 'DENIED')] }));
		expect(shareAclBlocked(input, facts())).toBeNull();
	});
	it('says nothing changed when the list is the same, even if a user is named by name', () => {
		expect(shareAclBlocked(parseShareAclInput(body()), facts())).toBe('Nothing to change.');
		const f = facts({ current: [bob] });
		expect(shareAclBlocked(parseShareAclInput(body({ entries: [add({ user: 'bob' })] })), f)).toBe('Nothing to change.');
		expect(shareAclBlocked(parseShareAclInput(body({ entries: [add({ sid: bobSid })] })), f)).toBe('Nothing to change.');
		expect(shareAclBlocked(parseShareAclInput(body({ entries: [add({ sid: bobSid }, 'CHANGE')] })), f)).toBeNull();
	});
	it('refuses an unknown share, an unknown user or group, and a part that could not be read', () => {
		expect(shareAclBlocked(parseShareAclInput(body({ share: 'nope' })), facts())).toMatch(/no SMB share called nope/);
		expect(shareAclBlocked(parseShareAclInput(body({ entries: [keepEveryone, add({ user: 'carol' })] })), facts())).toMatch(/no user called carol/);
		expect(shareAclBlocked(parseShareAclInput(body({ entries: [keepEveryone, add({ group: 'carol' })] })), facts())).toMatch(/no group called carol/);
		expect(shareAclBlocked(parseShareAclInput(body()), facts({ shareNames: null }))).toMatch(/shares could not be read/);
		expect(shareAclBlocked(parseShareAclInput(body()), facts({ current: null }))).toMatch(/could not be read/);
		expect(shareAclBlocked(parseShareAclInput(body({ entries: [keepEveryone, add({ user: 'bob' })] })), facts({ users: null }))).toMatch(/users of this server could not be read/);
		expect(shareAclBlocked(parseShareAclInput(body({ entries: [] })), facts())).toMatch(/at least one/);
	});
	it('refuses a local user or group without SMB access (TrueNAS does), but takes a directory one', () => {
		const local = parseShareAclInput(body({ entries: [keepEveryone, add({ user: 'nfs_user' })] }));
		expect(shareAclBlocked(local, facts())).toMatch(/nfs_user is a local account without SMB access/);
		expect(shareAclBlocked(parseShareAclInput(body({ entries: [keepEveryone, add({ group: 'nfs_users' })] })), facts())).toMatch(/nfs_users is a local group without SMB access/);
		expect(shareAclBlocked(parseShareAclInput(body({ entries: [keepEveryone, add({ user: 'alice' })] })), facts())).toBeNull();
		expect(shareAclBlocked(parseShareAclInput(body({ entries: [keepEveryone, add({ user: 'bob' })] })), facts())).toBeNull();
	});
	it('matches a name without regard to case', () => {
		expect(shareAclBlocked(parseShareAclInput(body({ entries: [keepEveryone, add({ user: 'BOB' })] })), facts())).toBeNull();
		expect(shareAclBlocked(parseShareAclInput(body({ entries: [keepEveryone, add({ group: 'ad\\STAFF' })] })), facts())).toBeNull();
	});
	it('refuses the same principal twice as allowed, however it is named', () => {
		const dup = parseShareAclInput(body({ entries: [add({ user: 'bob' }), add({ user: 'Bob' }, 'FULL')] }));
		expect(shareAclBlocked(dup, facts())).toMatch(/bob is on the list twice as allowed/);
		const viaSid = parseShareAclInput(body({ entries: [add({ sid: bobSid }), add({ user: 'bob' }, 'FULL')] }));
		expect(shareAclBlocked(viaSid, facts({ current: [bob] }))).toMatch(/twice/);
		// allow and deny for one principal is a normal way to carve out an exception
		const mixed = parseShareAclInput(body({ entries: [keepEveryone, add({ user: 'bob' }, 'READ', 'DENIED'), add({ user: 'bob' }, 'FULL')] }));
		expect(shareAclBlocked(mixed, facts())).toBeNull();
	});
	it('needs the tick for a list that lets nobody in', () => {
		const deny = body({ entries: [add({ sid: 'S-1-1-0' }, 'READ', 'DENIED'), add({ user: 'bob' })] });
		expect(shareAclBlocked(parseShareAclInput(deny), facts())).toMatch(/nobody in/);
		expect(shareAclBlocked(parseShareAclInput({ ...deny, acceptNoAccess: true }), facts())).toBeNull();
		const onlyDeny = body({ entries: [add({ user: 'bob' }, 'READ', 'DENIED')] });
		expect(shareAclBlocked(parseShareAclInput(onlyDeny), facts())).toMatch(/nobody in/);
	});
});

describe('against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];
	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('sharing.smb.setacl', (p) => p[0]);
		conn = new TrueNASConnection({ url: server.url, apiKey: 'write-key', allowInsecureTransport: true, isMethodAllowed: isWriteMethod, allowlistName: 'write', logger: quiet });
		conn.start();
		await conn.waitUntilReady(2000);
		writer = new Writer({ client: conn, authConfigured: true });
		audit = [];
		setAuditSink((l) => audit.push(l));
	});
	afterEach(async () => {
		await conn.stop();
		await server.close();
		setAuditSink((l) => console.log(l));
	});
	const actor = { id: 'oid-1', name: 'Kim' };
	const calls = () => server.calls.filter((c) => c.method.startsWith('sharing.smb.')).map((c) => [c.method, c.params]);

	it('sends the whole list in the order given, each principal in exactly one way, and nothing else', async () => {
		const input = parseShareAclInput(
			body({
				entries: [
					{ perm: 'READ', type: 'DENIED', who: { user: 'bob' } },
					{ perm: 'CHANGE', type: 'ALLOWED', who: { group: 'AD\\staff' } },
					{ perm: 'FULL', type: 'ALLOWED', who: { sid: 'S-1-1-0' } },
					{ perm: 'READ', type: 'ALLOWED', who: { id: { type: 'USER', id: 3002 } } }
				]
			})
		);
		await runShareAcl(writer, actor, input, facts());
		expect(calls()).toEqual([
			[
				'sharing.smb.setacl',
				[
					{
						share_name: 'test',
						share_acl: [
							{ ae_perm: 'READ', ae_type: 'DENIED', ae_who_id: { id_type: 'USER', id: 3001 } },
							{ ae_perm: 'CHANGE', ae_type: 'ALLOWED', ae_who_id: { id_type: 'GROUP', id: 4001 } },
							{ ae_perm: 'FULL', ae_type: 'ALLOWED', ae_who_sid: 'S-1-1-0' },
							{ ae_perm: 'READ', ae_type: 'ALLOWED', ae_who_id: { id_type: 'USER', id: 3002 } }
						]
					}
				]
			]
		]);
	});
	it('audits requested first and names who gets what, never anything else', async () => {
		const input = parseShareAclInput(body({ entries: [{ perm: 'FULL', type: 'ALLOWED', who: { sid: 'S-1-1-0' } }, { perm: 'READ', type: 'DENIED', who: { user: 'bob' } }] }));
		await runShareAcl(writer, actor, input, facts());
		const entries = audit.map((l) => JSON.parse(l.slice(8)) as { outcome: string; method?: string; target?: string });
		expect(entries[0]!.outcome).toBe('requested');
		expect(entries.find((e) => e.target)!.target).toBe('set the permissions of SMB share test to: allow FULL Everyone; deny READ bob');
	});
});

describe('the allowlist', () => {
	it('reads the share permissions with the read key and writes only setacl', () => {
		expect(isReadMethod('sharing.smb.getacl')).toBe(true);
		expect(isWriteMethod('sharing.smb.setacl')).toBe(true);
		expect(isReadMethod('sharing.smb.setacl')).toBe(false);
		expect(isWriteMethod('sharing.smb.getacl')).toBe(false);
	});
});
