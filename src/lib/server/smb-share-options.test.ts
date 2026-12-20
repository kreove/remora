import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { InputError } from './shares.ts';
import { parseShareOptionsInput, runShareOptions, shareOptionsBlocked, toShareOptions } from './smb-share-options.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import { deniesEveryHost, hostEntryProblem, hostListProblem, normalizeList, optionsChangeSet, type ShareOptionsFacts } from '../smb-share-options.ts';

// What 27.0.0 gave on file02 and file03 (2026-12-20): every share is a DEFAULT_SHARE with empty lists and enumeration off.
const raw = (over: Record<string, unknown> = {}) => ({
	id: 3,
	name: 'test',
	purpose: 'DEFAULT_SHARE',
	access_based_share_enumeration: false,
	options: { aapl_name_mangling: false, hostsallow: [], hostsdeny: [] },
	...over
});
const facts = (over: Partial<ShareOptionsFacts> = {}): ShareOptionsFacts => ({ ...(toShareOptions(raw()) as ShareOptionsFacts), ...over });
const body = (over: Record<string, unknown> = {}) => ({ share: 'test', ...over });

describe('host list entries', () => {
	it('accepts what Samba accepts', () => {
		for (const ok of ['192.168.0.200', '150.203.', '10.', '10.2.1.0/24', '10.2.1.0/255.255.255.0', 'fd00::/64', 'fd00::5', 'ALL', 'all', 'LOCAL', '150.203. EXCEPT 150.203.6.66', 'EXCEPT', '0.0.0.0/0'])
			expect([ok, hostEntryProblem(ok)]).toEqual([ok, null]);
	});
	it('refuses names, malformed networks and misplaced EXCEPT', () => {
		for (const bad of ['', '   ', 'nas.example.com', '10.2.1.0/33', '10.2.1.0/', '10.2.1.256', 'fd00::/129', '10.2.1.0/24; ALL', '10.2.1.5\u0000'])
			expect([bad, hostEntryProblem(bad) !== null]).toEqual([bad, true]);
	});
	it('refuses a repeat in any spelling, and too many', () => {
		expect(hostListProblem(['10.1.', '10.1.'])).toMatch(/twice/);
		expect(hostListProblem(['all', 'ALL'])).toMatch(/twice/);
		expect(hostListProblem(Array.from({ length: 65 }, (_, i) => `10.${i}.`))).toMatch(/At most 64/);
		expect(hostListProblem(['10.1.', '10.2.'])).toBeNull();
	});
	it('lets EXCEPT stand once, with an address on each side, however TrueNAS splits it', () => {
		expect(hostListProblem(['150.203. EXCEPT 150.203.6.66'])).toBeNull();
		expect(hostListProblem(['150.203.', 'EXCEPT', '150.203.6.66'])).toBeNull();
		expect(hostListProblem(['EXCEPT', '10.1.'])).toMatch(/before it and after it/);
		expect(hostListProblem(['10.1.', 'EXCEPT'])).toMatch(/before it and after it/);
		expect(hostListProblem(['10.1.', 'EXCEPT', '10.1.6.', 'EXCEPT', '10.1.7.'])).toMatch(/once/);
		expect(hostListProblem(['10.1. EXCEPT 10.1.', ])).toMatch(/twice/);
	});
	it('keeps a list as words', () => expect(normalizeList(['  10.   EXCEPT   10.1. ', '10.9.'])).toEqual(['10.', 'EXCEPT', '10.1.', '10.9.']));
});

describe('turning every host away', () => {
	it('is a deny of ALL or a /0 network with nothing allowed', () => {
		expect(deniesEveryHost([], ['ALL'])).toBe(true);
		expect(deniesEveryHost([], ['0.0.0.0/0'])).toBe(true);
		expect(deniesEveryHost([], ['::/0'])).toBe(true);
		expect(deniesEveryHost([], ['ALL', 'EXCEPT', '10.2.1.5'])).toBe(false);
		expect(deniesEveryHost([], ['ALL EXCEPT 10.2.1.5'])).toBe(false);
		expect(deniesEveryHost(['10.2.1.0/24'], ['ALL'])).toBe(false);
		expect(deniesEveryHost([], ['10.9.'])).toBe(false);
		expect(deniesEveryHost([], [])).toBe(false);
	});
});

describe('toShareOptions', () => {
	it('reads the real answer', () => {
		expect(toShareOptions(raw())).toEqual({ id: 3, name: 'test', purpose: 'DEFAULT_SHARE', accessBasedShareEnumeration: false, hosts: { allow: [], deny: [], aaplNameMangling: false } });
	});
	it('has no host lists for another purpose, and nothing at all when a needed field is missing', () => {
		expect(toShareOptions(raw({ purpose: 'TIMEMACHINE_SHARE' }))?.hosts).toBeNull();
		expect(toShareOptions(raw({ options: { hostsallow: 'x' } }))?.hosts).toBeNull();
		expect(toShareOptions(raw({ access_based_share_enumeration: undefined }))).toBeNull();
		expect(toShareOptions(null)).toBeNull();
	});
});

describe('parseShareOptionsInput', () => {
	it('takes the three options and the tick', () => {
		expect(parseShareOptionsInput(body({ accessBasedShareEnumeration: true, hostsallow: [' 10.1.  '], hostsdeny: ['ALL'], acceptDenyAll: true }))).toEqual({
			share: 'test',
			accessBasedShareEnumeration: true,
			hostsallow: ['10.1.'],
			hostsdeny: ['ALL'],
			acceptDenyAll: true
		});
	});
	it('refuses every other key and wrong types', () => {
		for (const extra of [{ purpose: 'LEGACY_SHARE' }, { guestok: true }, { options: {} }, { name: 'x' }, { path: '/mnt/a' }, { aapl_name_mangling: true }])
			expect(() => parseShareOptionsInput(body({ accessBasedShareEnumeration: true, ...extra }))).toThrow();
		expect(() => parseShareOptionsInput(body({ hostsallow: 'ALL' }))).toThrow(InputError);
		expect(() => parseShareOptionsInput(body({ hostsallow: [1] }))).toThrow(InputError);
		expect(() => parseShareOptionsInput(body({ accessBasedShareEnumeration: 'yes' }))).toThrow(InputError);
		expect(() => parseShareOptionsInput(body({ acceptDenyAll: 1, hostsdeny: [] }))).toThrow(InputError);
		expect(() => parseShareOptionsInput({ accessBasedShareEnumeration: true })).toThrow(/Pick a share/);
		expect(() => parseShareOptionsInput(body())).toThrow(/Nothing to change/);
	});
});

describe('shareOptionsBlocked', () => {
	const input = (over: Record<string, unknown>) => parseShareOptionsInput(body(over));
	it('stops when the shares could not be read or there is no such share', () => {
		expect(shareOptionsBlocked(input({ accessBasedShareEnumeration: true }), 'unreadable')).toMatch(/could not be read/);
		expect(shareOptionsBlocked(input({ accessBasedShareEnumeration: true }), null)).toMatch(/no SMB share called test/);
	});
	it('refuses a change that is none', () => {
		expect(shareOptionsBlocked(input({ accessBasedShareEnumeration: false }), facts())).toBe('Nothing to change.');
		expect(shareOptionsBlocked(input({ hostsallow: [] }), facts())).toBe('Nothing to change.');
	});
	it('leaves the host lists of another purpose alone, but not enumeration', () => {
		const tm = facts({ purpose: 'TIMEMACHINE_SHARE', hosts: null });
		expect(shareOptionsBlocked(input({ hostsallow: ['10.1.'] }), tm)).toMatch(/TIMEMACHINE_SHARE/);
		expect(shareOptionsBlocked(input({ accessBasedShareEnumeration: true }), tm)).toBeNull();
	});
	it('says so when the lists of a default share could not be read', () => {
		expect(shareOptionsBlocked(input({ hostsdeny: ['10.1.'] }), facts({ hosts: null }))).toMatch(/could not be read/);
	});
	it('names which list holds a bad entry', () => {
		expect(shareOptionsBlocked(input({ hostsallow: ['nas.local'] }), facts())).toMatch(/^Hosts allowed: .*nas\.local/);
		expect(shareOptionsBlocked(input({ hostsdeny: ['10.1.', '10.1.'] }), facts())).toMatch(/^Hosts denied: .*twice/);
	});
	it('needs the tick when every host would be turned away, in either list that makes it so', () => {
		expect(shareOptionsBlocked(input({ hostsdeny: ['ALL'] }), facts())).toMatch(/Tick the box/);
		expect(shareOptionsBlocked(input({ hostsdeny: ['ALL'], acceptDenyAll: true }), facts())).toBeNull();
		expect(shareOptionsBlocked(input({ hostsdeny: ['ALL'], hostsallow: ['10.2.1.0/24'] }), facts())).toBeNull();
		// emptying the allow list of a share that denies everyone turns everyone away too
		const open = facts({ hosts: { allow: ['10.2.1.0/24'], deny: ['ALL'], aaplNameMangling: false } });
		expect(shareOptionsBlocked(input({ hostsallow: [] }), open)).toMatch(/Tick the box/);
		// an unrelated change on a share that already denies everyone does not ask again
		const closed = facts({ hosts: { allow: [], deny: ['ALL'], aaplNameMangling: false } });
		expect(shareOptionsBlocked(input({ accessBasedShareEnumeration: true }), closed)).toBeNull();
	});
	it('computes only what differs', () => {
		const f = facts({ hosts: { allow: ['10.1.'], deny: [], aaplNameMangling: false } });
		expect(optionsChangeSet(f, { accessBasedShareEnumeration: false, hostsallow: ['10.1.'], hostsdeny: ['10.9.'] })).toEqual({ hostsdeny: ['10.9.'] });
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
		server.handlers.set('sharing.smb.update', (p) => p[1]);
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

	it('sends enumeration alone as just that field', async () => {
		await runShareOptions(writer, actor, parseShareOptionsInput(body({ accessBasedShareEnumeration: true })), facts());
		expect(calls()).toEqual([['sharing.smb.update', [3, { access_based_share_enumeration: true }]]]);
	});
	it('sends one changed list inside the whole options object, the other list and the Apple flag as they were', async () => {
		const f = facts({ hosts: { allow: ['10.1.'], deny: ['10.9.'], aaplNameMangling: true } });
		await runShareOptions(writer, actor, parseShareOptionsInput(body({ hostsdeny: ['10.9.', '10.8.'] })), f);
		expect(calls()).toEqual([
			['sharing.smb.update', [3, { purpose: 'DEFAULT_SHARE', options: { purpose: 'DEFAULT_SHARE', aapl_name_mangling: true, hostsallow: ['10.1.'], hostsdeny: ['10.9.', '10.8.'] } }]]
		]);
	});
	it('sends both kinds in one call', async () => {
		await runShareOptions(writer, actor, parseShareOptionsInput(body({ accessBasedShareEnumeration: true, hostsallow: ['10.1.'] })), facts());
		expect(calls()).toEqual([
			['sharing.smb.update', [3, { access_based_share_enumeration: true, purpose: 'DEFAULT_SHARE', options: { purpose: 'DEFAULT_SHARE', aapl_name_mangling: false, hostsallow: ['10.1.'], hostsdeny: [] } }]]
		]);
	});
	it('audits requested first and names the fields, never the addresses', async () => {
		await runShareOptions(writer, actor, parseShareOptionsInput(body({ accessBasedShareEnumeration: true, hostsallow: ['10.77.1.0/24'] })), facts());
		const lines = audit.map((l) => JSON.parse(l.replace(/^\[audit\] /, '')));
		expect(lines.map((l) => l.outcome)).toEqual(['requested', 'ok']);
		expect(lines[0].target).toBe('change the access options of SMB share test (access-based enumeration, hosts allowed)');
		expect(audit.join('\n')).not.toContain('10.77.1.0');
	});
});

describe('the allowlist', () => {
	it('uses the update that is already listed, and adds nothing else', () => {
		expect(isWriteMethod('sharing.smb.update')).toBe(true);
		expect(isReadMethod('sharing.smb.update')).toBe(false);
		expect(isReadMethod('sharing.smb.query')).toBe(true);
	});
});

describe('what TrueNAS stores', () => {
	it('reads a list it split into words as words, and compares a typed line the same way (seen on file02, 2026-12-20)', () => {
		const stored = toShareOptions(raw({ options: { aapl_name_mangling: false, hostsallow: [], hostsdeny: ['10.2.9.', '150.203.', 'EXCEPT', '150.203.6.66'] } })) as ShareOptionsFacts;
		expect(stored.hosts?.deny).toEqual(['10.2.9.', '150.203.', 'EXCEPT', '150.203.6.66']);
		expect(shareOptionsBlocked(parseShareOptionsInput(body({ hostsdeny: ['10.2.9.', '150.203. EXCEPT 150.203.6.66'] })), stored)).toBe('Nothing to change.');
	});
});
