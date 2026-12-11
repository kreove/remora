import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { IscsiChoices, IscsiResponse } from '../iscsi.ts';
import { setAuditSink } from './audit.ts';
import { toIscsi } from './iscsi.ts';
import { iscsiBlocked, nextAuthTag, parseIscsiInput, runIscsi, type IscsiContext, type IscsiInput } from './iscsi-writes.ts';
import { InputError } from './shares.ts';
import { raw } from './testing/iscsi-state.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const state = (o?: Parameters<typeof raw>[0]): IscsiResponse => toIscsi(raw(o));
const choices: IscsiChoices = { disks: { 'zvol/tank/spare': 'spare', 'zvol/tank/vol1': 'vol1', 'zvol/tank/new': 'new' }, listen: ['0.0.0.0', '10.2.110.23', '10.2.110.24'] };
const ctx = (o: Partial<IscsiContext> = {}): IscsiContext => ({ choices, ...o });
const blocked = (input: unknown, s = state(), c = ctx()) => iscsiBlocked(parseIscsiInput(input), s, c);
const group = { portal: 1, initiator: null, authmethod: 'NONE', auth: null };

describe('parseIscsiInput', () => {
	it('refuses unknown actions and any key the action does not know', () => {
		expect(() => parseIscsiInput({ action: 'global-update' })).toThrow(/Unknown iSCSI action/);
		expect(() => parseIscsiInput(null)).toThrow(InputError);
		expect(() => parseIscsiInput({ action: 'target-delete', id: 1, confirm: 'x', force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseIscsiInput({ action: 'extent-delete', id: 1, confirm: 'x', remove: true })).toThrow(/Not accepted here: remove/);
		expect(() => parseIscsiInput({ action: 'extent-create', name: 'a', type: 'DISK', disk: 'zvol/x', serial: 'abc' })).toThrow(/Not accepted here: serial/);
		expect(() => parseIscsiInput({ action: 'extent-create', name: 'a', type: 'DISK', disk: 'zvol/x', vendor: 'V', product_id: 'P' })).toThrow(/Not accepted here/);
		expect(() => parseIscsiInput({ action: 'target-create', name: 'a', groups: [{ ...group, mode: 'FC' }] })).toThrow(/Not accepted in a group: mode/);
		expect(() => parseIscsiInput({ action: 'target-create', name: 'a', groups: [], mode: 'FC' })).toThrow(/Not accepted here: mode/);
	});

	it('checks types', () => {
		expect(() => parseIscsiInput({ action: 'target-delete', id: '1' })).toThrow(/whole number/);
		expect(() => parseIscsiInput({ action: 'target-delete', id: -1 })).toThrow(/whole number/);
		expect(() => parseIscsiInput({ action: 'extent-create', name: 'a', type: 'TAPE' })).toThrow(/DISK or FILE/);
		expect(() => parseIscsiInput({ action: 'extent-create', name: 'a', type: 'DISK', blocksize: 1024 })).toThrow(/512 or 4096/);
		expect(() => parseIscsiInput({ action: 'target-create', name: 'a', groups: [{ portal: 1, authmethod: 'CHAP', auth: null }] })).toThrow(/Pick the CHAP credential/);
		expect(() => parseIscsiInput({ action: 'target-create', name: 'a', groups: [{ portal: 1, authmethod: 'NONE', auth: 3 }] })).toThrow(/no credential/);
		expect(() => parseIscsiInput({ action: 'target-create', name: 'a', groups: [{ portal: 1, authmethod: 'KERBEROS' }] })).toThrow(/NONE, CHAP or CHAP_MUTUAL/);
		expect(() => parseIscsiInput({ action: 'auth-create', user: 'u' })).toThrow(/secret is required/);
		expect(() => parseIscsiInput({ action: 'portal-create', listen: 'x' })).toThrow(/must be a list/);
	});

	it('trims names but takes secrets exactly as typed', () => {
		expect(parseIscsiInput({ action: 'target-create', name: ' ds ', groups: [] })).toMatchObject({ name: 'ds' });
		expect(parseIscsiInput({ action: 'auth-create', user: ' u ', secret: ' padded-secret ' })).toMatchObject({ user: 'u', secret: ' padded-secret ' });
	});
});

describe('targets', () => {
	it('creates a target with a free name and valid groups', () => {
		expect(blocked({ action: 'target-create', name: 'new', groups: [group] })).toBeNull();
		expect(blocked({ action: 'target-create', name: 'DS1', groups: [group] })).toMatch(/lowercase/);
		expect(blocked({ action: 'target-create', name: 'ds1', groups: [group] })).toMatch(/already a target/);
		expect(blocked({ action: 'target-create', name: 'new', groups: [] })).toMatch(/at least one group/);
		expect(blocked({ action: 'target-create', name: 'new', groups: [{ ...group, portal: 9 }] })).toMatch(/no portal 9/);
		expect(blocked({ action: 'target-create', name: 'new', groups: [group, group] })).toMatch(/used twice/);
		expect(blocked({ action: 'target-create', name: 'new', groups: [{ ...group, initiator: 9 }] })).toMatch(/no initiator group 9/);
		expect(blocked({ action: 'target-create', name: 'new', groups: [{ ...group, authmethod: 'CHAP', auth: 99 }] })).toMatch(/No CHAP credential has the tag 99/);
		expect(blocked({ action: 'target-create', name: 'new', groups: [{ ...group, authmethod: 'CHAP', auth: 5 }] })).toBeNull();
		expect(blocked({ action: 'target-create', name: 'new', groups: [{ ...group, authmethod: 'CHAP_MUTUAL', auth: 5 }] })).toMatch(/peer user/);
	});

	it('needs acceptance to rename or regroup a target a client is connected to', () => {
		expect(blocked({ action: 'target-update', id: 1, name: 'ds1-renamed' })).toMatch(/cut off 1 connected client on ds1/);
		expect(blocked({ action: 'target-update', id: 1, name: 'ds1-renamed', acceptDisconnect: true })).toBeNull();
		expect(blocked({ action: 'target-update', id: 1, groups: [group] })).toMatch(/cut off/);
		// ds2 has nobody connected, and an alias change cuts nobody off
		expect(blocked({ action: 'target-update', id: 2, name: 'ds2b' })).toBeNull();
		expect(blocked({ action: 'target-update', id: 1, alias: 'nice name' })).toBeNull();
		expect(blocked({ action: 'target-update', id: 1 })).toMatch(/Nothing to change/);
		expect(blocked({ action: 'target-update', id: 1, name: 'ds2', acceptDisconnect: true })).toMatch(/already a target/);
		expect(blocked({ action: 'target-update', id: 99, name: 'x' })).toMatch(/no such target/);
	});

	it('deletes only a target nobody is connected to and nothing is presented by, with its name typed', () => {
		expect(blocked({ action: 'target-delete', id: 1, confirm: 'ds1' })).toMatch(/connected client/);
		expect(blocked({ action: 'target-delete', id: 2, confirm: 'ds2' })).toMatch(/still presents 1 LUN \(file1\)/);
		const bare = state({ links: [] });
		expect(iscsiBlocked(parseIscsiInput({ action: 'target-delete', id: 2, confirm: '' }), bare, ctx())).toMatch(/Type the target's name \(ds2\)/);
		expect(iscsiBlocked(parseIscsiInput({ action: 'target-delete', id: 2, confirm: 'ds2' }), bare, ctx())).toBeNull();
	});
});

describe('extents', () => {
	const zvol = { action: 'extent-create', name: 'fresh', type: 'DISK', disk: 'zvol/tank/new' };
	const file = { action: 'extent-create', name: 'fresh', type: 'FILE', path: '/mnt/tank/iscsi/new.img', filesize: 2 ** 30 };

	it('creates a zvol extent only from an offered zvol that is not an extent yet', () => {
		expect(blocked(zvol)).toBeNull();
		expect(blocked({ ...zvol, disk: 'zvol/tank/other' })).toMatch(/not a zvol TrueNAS offers/);
		expect(blocked({ ...zvol, disk: 'zvol/tank/vol1' })).toMatch(/already the extent vol1/);
		expect(blocked({ ...zvol, disk: '' })).toMatch(/Pick a zvol/);
		expect(blocked({ ...zvol, name: 'vol1' })).toMatch(/already an extent called vol1/);
		expect(blocked({ ...zvol, name: 'bad name' })).toMatch(/Use letters/);
	});

	it('creates a file extent only at a new path in an existing folder', () => {
		expect(blocked(file, state(), ctx({ path: 'free' }))).toBeNull();
		expect(blocked(file, state(), ctx({ path: 'exists' }))).toMatch(/already exists/);
		expect(blocked(file, state(), ctx({ path: 'no-folder' }))).toMatch(/folder .* does not exist/);
		expect(blocked(file, state(), ctx())).toMatch(/Could not check/);
		expect(blocked({ ...file, path: '/etc/shadow' }, state(), ctx({ path: 'free' }))).toMatch(/under \/mnt/);
		expect(blocked({ ...file, path: '/mnt/tank/file1.img' }, state(), ctx({ path: 'free' }))).toMatch(/dataset/);
		expect(blocked({ ...file, path: '/mnt/tank/iscsi/file1.img' }, state(), ctx({ path: 'free' }))).toMatch(/already an extent/);
		expect(blocked({ ...file, filesize: 100 }, state(), ctx({ path: 'free' }))).toMatch(/between 1 MiB and 64 TiB/);
		expect(blocked({ ...file, filesize: 2 ** 30 + 1 }, state(), ctx({ path: 'free' }))).toMatch(/multiple of the block size/);
	});

	it('needs acceptance to switch off or make read-only an extent a client is connected to', () => {
		expect(blocked({ action: 'extent-update', id: 10, enabled: false })).toMatch(/cut off 1 connected client/);
		expect(blocked({ action: 'extent-update', id: 10, ro: true })).toMatch(/cut off/);
		expect(blocked({ action: 'extent-update', id: 10, ro: true, acceptDisconnect: true })).toBeNull();
		expect(blocked({ action: 'extent-update', id: 10, comment: 'note' })).toBeNull();
		expect(blocked({ action: 'extent-update', id: 10, name: 'renamed' })).toBeNull();
		expect(blocked({ action: 'extent-update', id: 10 })).toMatch(/Nothing to change/);
		// extent 11 is on ds2, nobody connected
		expect(blocked({ action: 'extent-update', id: 11, enabled: true })).toBeNull();
		expect(blocked({ action: 'extent-update', id: 11, ro: false })).toBeNull();
	});

	it('deletes only an extent no target presents, with its name typed', () => {
		expect(blocked({ action: 'extent-delete', id: 10, confirm: 'vol1' })).toMatch(/still a LUN of ds1/);
		expect(blocked({ action: 'extent-delete', id: 12, confirm: '' })).toMatch(/Type the extent's name \(spare\)/);
		expect(blocked({ action: 'extent-delete', id: 12, confirm: 'spare' })).toBeNull();
		expect(blocked({ action: 'extent-delete', id: 99, confirm: 'x' })).toMatch(/no such extent/);
	});
});

describe('LUNs', () => {
	it('adds a free, unlocked extent once, to one target only', () => {
		expect(blocked({ action: 'lun-add', target: 1, extent: 12 })).toBeNull();
		expect(blocked({ action: 'lun-add', target: 1, extent: 12, lunid: 5 })).toBeNull();
		expect(blocked({ action: 'lun-add', target: 1, extent: 12, lunid: 0 })).toMatch(/already has a LUN 0/);
		expect(blocked({ action: 'lun-add', target: 1, extent: 12, lunid: 2000 })).toMatch(/0 to 1023/);
		expect(blocked({ action: 'lun-add', target: 1, extent: 10 })).toMatch(/already a LUN of ds1/);
		expect(blocked({ action: 'lun-add', target: 2, extent: 10 })).toMatch(/Two targets on one disk/);
		expect(blocked({ action: 'lun-add', target: 9, extent: 12 })).toMatch(/no such target/);
		expect(blocked({ action: 'lun-add', target: 1, extent: 99 })).toMatch(/no such extent/);
	});

	it('removes a LUN with the target typed, and needs acceptance while clients are connected', () => {
		expect(blocked({ action: 'lun-remove', id: 100, confirm: '' })).toMatch(/Type the target's name \(ds1\)/);
		expect(blocked({ action: 'lun-remove', id: 100, confirm: 'ds1' })).toMatch(/cut off 1 connected client/);
		expect(blocked({ action: 'lun-remove', id: 100, confirm: 'ds1', acceptDisconnect: true })).toBeNull();
		expect(blocked({ action: 'lun-remove', id: 101, confirm: 'ds2' })).toBeNull();
		expect(blocked({ action: 'lun-remove', id: 999, confirm: 'x' })).toMatch(/no such LUN/);
	});
});

describe('portals and initiator groups', () => {
	it('only listens on addresses TrueNAS offers', () => {
		expect(blocked({ action: 'portal-create', listen: ['10.2.110.24'] })).toBeNull();
		expect(blocked({ action: 'portal-create', listen: ['192.168.1.1'] })).toMatch(/not an address TrueNAS offers/);
		expect(blocked({ action: 'portal-create', listen: [] })).toMatch(/at least one address/);
		expect(blocked({ action: 'portal-create', listen: ['0.0.0.0', '0.0.0.0'] })).toMatch(/twice/);
	});

	it('needs acceptance to move a portal that a connected target uses', () => {
		expect(blocked({ action: 'portal-update', id: 1, listen: ['10.2.110.24'] })).toMatch(/cut off/);
		expect(blocked({ action: 'portal-update', id: 1, listen: ['10.2.110.24'], acceptDisconnect: true })).toBeNull();
		expect(blocked({ action: 'portal-update', id: 1, comment: 'renamed' })).toBeNull();
		expect(blocked({ action: 'portal-update', id: 1, listen: ['10.2.110.23'] })).toMatch(/Nothing to change/);
	});

	it('deletes a portal or an initiator group only when no target uses it', () => {
		expect(blocked({ action: 'portal-delete', id: 1 })).toMatch(/used by ds1, ds2/);
		expect(blocked({ action: 'initiator-delete', id: 1 })).toMatch(/used by ds1/);
		const unused = state({ targets: [] , links: [], sessions: [] });
		expect(iscsiBlocked(parseIscsiInput({ action: 'portal-delete', id: 1 }), unused, ctx())).toBeNull();
		expect(iscsiBlocked(parseIscsiInput({ action: 'initiator-delete', id: 1 }), unused, ctx())).toBeNull();
	});

	it('checks initiator entries and only asks for acceptance when the list shrinks', () => {
		expect(blocked({ action: 'initiator-create', initiators: ['iqn.1998-01.com.vmware:esx2', '10.2.110.0/24'] })).toBeNull();
		expect(blocked({ action: 'initiator-create', initiators: [] })).toBeNull();
		expect(blocked({ action: 'initiator-create', initiators: ['two words'] })).toMatch(/not a name or address/);
		expect(blocked({ action: 'initiator-create', initiators: ['a', 'a'] })).toMatch(/twice/);
		expect(blocked({ action: 'initiator-update', id: 1, initiators: ['iqn.1998-01.com.vmware:esx1', 'iqn.1998-01.com.vmware:esx2'] })).toBeNull();
		expect(blocked({ action: 'initiator-update', id: 1, initiators: ['iqn.1998-01.com.vmware:esx2'] })).toMatch(/cut off/);
		expect(blocked({ action: 'initiator-update', id: 1, initiators: [] })).toMatch(/cut off/);
	});
});

describe('CHAP credentials', () => {
	const create = { action: 'auth-create', user: 'esx2', secret: 'abcdefghijkl' };

	it('wants a 12 to 16 character secret and keeps peer details consistent', () => {
		expect(blocked(create)).toBeNull();
		expect(blocked({ ...create, secret: 'short' })).toMatch(/12 to 16/);
		expect(blocked({ ...create, peeruser: 'srv' })).toMatch(/Peer:/);
		expect(blocked({ ...create, peeruser: 'srv', peersecret: 'abcdefghijkl' })).toMatch(/must differ/);
		expect(blocked({ ...create, peeruser: 'srv', peersecret: 'mnopqrstuvwx' })).toBeNull();
		expect(blocked({ ...create, discovery: 'CHAP_MUTUAL' })).toMatch(/peer user and secret/);
		expect(blocked({ ...create, tag: 5, user: 'esx1' })).toMatch(/already has the user esx1/);
		expect(blocked({ ...create, tag: 5 })).toBeNull();
	});

	it('allows one mutual-discovery credential in the whole system', () => {
		const s = state({ auth: [{ id: 7, user: 'a', peeruser: 'p', tag: 1, discovery_auth: 'CHAP_MUTUAL' }] });
		expect(iscsiBlocked(parseIscsiInput({ ...create, peeruser: 'srv', peersecret: 'mnopqrstuvwx', discovery: 'CHAP_MUTUAL' }), s, ctx())).toMatch(/Only one credential/);
	});

	it('takes the next free tag when none is given', () => {
		expect(nextAuthTag(state())).toBe(6);
		expect(nextAuthTag(state({ auth: [] }))).toBe(1);
	});

	it('needs acceptance to change a credential a connected target uses', () => {
		expect(blocked({ action: 'auth-update', id: 7, secret: 'abcdefghijkl' })).toMatch(/cut off 1 connected client/);
		expect(blocked({ action: 'auth-update', id: 7, secret: 'abcdefghijkl', acceptDisconnect: true })).toBeNull();
		expect(blocked({ action: 'auth-update', id: 7, secret: 'short', acceptDisconnect: true })).toMatch(/12 to 16/);
		expect(blocked({ action: 'auth-update', id: 7 })).toMatch(/Nothing to change/);
		expect(blocked({ action: 'auth-update', id: 7, peeruser: 'srv', acceptDisconnect: true })).toMatch(/peer secret/i);
	});

	it('refuses to delete the last credential of a tag a target uses', () => {
		expect(blocked({ action: 'auth-delete', id: 7 })).toMatch(/used by ds1/);
		const two = state({ auth: [{ id: 7, user: 'a', peeruser: '', tag: 5, discovery_auth: 'NONE' }, { id: 8, user: 'b', peeruser: '', tag: 5, discovery_auth: 'NONE' }] });
		expect(iscsiBlocked(parseIscsiInput({ action: 'auth-delete', id: 8 }), two, ctx())).toBeNull();
	});
});

describe('a part TrueNAS could not answer', () => {
	it('stops every change', () => {
		const s = toIscsi(raw({ problems: ['LUNs: timed out'] }));
		expect(iscsiBlocked(parseIscsiInput({ action: 'portal-create', listen: ['0.0.0.0'] }), s, ctx())).toMatch(/could not be read completely .*LUNs: timed out/);
	});
});

describe('the allowlist', () => {
	it('lists exactly the iSCSI writes Remora builds, and never the global settings', () => {
		const writes = ['target', 'extent', 'portal', 'initiator', 'auth'].flatMap((k) => ['create', 'update', 'delete'].map((a) => `iscsi.${k}.${a}`)).filter((m) => m !== 'iscsi.targetextent.update');
		for (const m of [...writes, 'iscsi.targetextent.create', 'iscsi.targetextent.delete']) {
			expect(isWriteMethod(m), m).toBe(true);
			expect(isReadMethod(m), m).toBe(false);
		}
		for (const m of ['iscsi.global.update', 'iscsi.targetextent.update', 'iscsi.extent.disk_choices', 'iscsi.auth.query', 'iscsi.target.validate_name', 'fc.fc_host.create']) expect(isWriteMethod(m), m).toBe(false);
	});
});

describe('the calls against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		for (const m of ['create', 'update', 'delete']) for (const k of ['target', 'extent', 'portal', 'initiator', 'auth']) server.handlers.set(`iscsi.${k}.${m}`, () => (m === 'delete' ? true : { id: 77 }));
		server.handlers.set('iscsi.targetextent.create', () => ({ id: 78 }));
		server.handlers.set('iscsi.targetextent.delete', () => true);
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

	const send = (input: unknown, s = state()) => runIscsi(writer, actor, parseIscsiInput(input) as IscsiInput, s);
	const last = () => server.calls.at(-1);

	it('creates a target with ISCSI mode and the groups as given', async () => {
		await send({ action: 'target-create', name: 'new', alias: 'a', groups: [{ portal: 1, initiator: 1, authmethod: 'CHAP', auth: 5 }] });
		expect(last()).toEqual({ method: 'iscsi.target.create', params: [{ name: 'new', mode: 'ISCSI', alias: 'a', groups: [{ portal: 1, initiator: 1, authmethod: 'CHAP', auth: 5 }] }] });
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok']);
		expect(audit.at(-1)).toContain('create target new (1 group)');
	});

	it('sends only the fields that changed on a target update', async () => {
		await send({ action: 'target-update', id: 2, alias: 'renamed', name: 'ds2', acceptDisconnect: false });
		expect(last()).toEqual({ method: 'iscsi.target.update', params: [2, { alias: 'renamed' }] });
		await send({ action: 'target-update', id: 2, alias: '' });
		expect(last()).toEqual({ method: 'iscsi.target.update', params: [2, { alias: null }] });
	});

	it('deletes with the id alone: never force, never remove', async () => {
		await send({ action: 'target-delete', id: 2, confirm: 'ds2' });
		expect(last()).toEqual({ method: 'iscsi.target.delete', params: [2] });
		await send({ action: 'extent-delete', id: 12, confirm: 'spare' });
		expect(last()).toEqual({ method: 'iscsi.extent.delete', params: [12] });
		expect(audit.at(-1)).toContain('the zvol or file is kept');
		await send({ action: 'lun-remove', id: 101, confirm: 'ds2' });
		expect(last()).toEqual({ method: 'iscsi.targetextent.delete', params: [101] });
		await send({ action: 'portal-delete', id: 1 });
		expect(last()).toEqual({ method: 'iscsi.portal.delete', params: [1] });
		await send({ action: 'initiator-delete', id: 1 });
		expect(last()).toEqual({ method: 'iscsi.initiator.delete', params: [1] });
		await send({ action: 'auth-delete', id: 7 });
		expect(last()).toEqual({ method: 'iscsi.auth.delete', params: [7] });
	});

	it('creates extents with only the fields it builds', async () => {
		await send({ action: 'extent-create', name: 'fresh', type: 'DISK', disk: 'zvol/tank/new', comment: 'c' });
		expect(last()).toEqual({ method: 'iscsi.extent.create', params: [{ name: 'fresh', type: 'DISK', blocksize: 512, ro: false, enabled: true, comment: 'c', disk: 'zvol/tank/new' }] });
		await send({ action: 'extent-create', name: 'filey', type: 'FILE', path: '/mnt/tank/i/f.img', filesize: 2 ** 30, blocksize: 4096, ro: true, enabled: false });
		expect(last()).toEqual({ method: 'iscsi.extent.create', params: [{ name: 'filey', type: 'FILE', blocksize: 4096, ro: true, enabled: false, path: '/mnt/tank/i/f.img', filesize: 2 ** 30 }] });
		for (const c of server.calls.filter((x) => x.method === 'iscsi.extent.create')) expect(JSON.stringify(c.params)).not.toMatch(/serial|vendor|product_id|xen|insecure_tpc|avail_threshold|rpm/);
	});

	it('updates an extent with the fields that differ only', async () => {
		await send({ action: 'extent-update', id: 11, enabled: true, comment: 'scratch', acceptDisconnect: false });
		expect(last()).toEqual({ method: 'iscsi.extent.update', params: [11, { enabled: true }] });
	});

	it('adds a LUN, with the number only when one was asked for', async () => {
		await send({ action: 'lun-add', target: 1, extent: 12 });
		expect(last()).toEqual({ method: 'iscsi.targetextent.create', params: [{ target: 1, extent: 12 }] });
		await send({ action: 'lun-add', target: 1, extent: 12, lunid: 4 });
		expect(last()).toEqual({ method: 'iscsi.targetextent.create', params: [{ target: 1, extent: 12, lunid: 4 }] });
	});

	it('sends portal addresses as {ip} (the port is TrueNAS\'s global one)', async () => {
		await send({ action: 'portal-create', comment: 'p', listen: ['10.2.110.24', '0.0.0.0'] });
		expect(last()).toEqual({ method: 'iscsi.portal.create', params: [{ comment: 'p', listen: [{ ip: '10.2.110.24' }, { ip: '0.0.0.0' }] }] });
		await send({ action: 'portal-update', id: 1, listen: ['10.2.110.24'], acceptDisconnect: true });
		expect(last()).toEqual({ method: 'iscsi.portal.update', params: [1, { listen: [{ ip: '10.2.110.24' }] }] });
	});

	it('sends initiator groups as lists', async () => {
		await send({ action: 'initiator-create', comment: 'esx', initiators: ['iqn.x:1'] });
		expect(last()).toEqual({ method: 'iscsi.initiator.create', params: [{ comment: 'esx', initiators: ['iqn.x:1'] }] });
	});

	it('sends a CHAP secret once and keeps it out of the audit log', async () => {
		await send({ action: 'auth-create', user: 'esx2', secret: 'abcdefghijkl', peeruser: 'srv', peersecret: 'mnopqrstuvwx', discovery: 'NONE' });
		expect(last()).toEqual({ method: 'iscsi.auth.create', params: [{ user: 'esx2', secret: 'abcdefghijkl', tag: 6, discovery_auth: 'NONE', peeruser: 'srv', peersecret: 'mnopqrstuvwx' }] });
		await send({ action: 'auth-update', id: 7, secret: 'zyxwvutsrqpo', acceptDisconnect: true });
		expect(last()).toEqual({ method: 'iscsi.auth.update', params: [7, { secret: 'zyxwvutsrqpo' }] });
		const log = audit.join('\n');
		expect(log).not.toMatch(/abcdefghijkl|mnopqrstuvwx|zyxwvutsrqpo/);
		expect(log).toContain('create CHAP credential for esx2 (tag 6, mutual)');
		expect(log).toContain('change CHAP credential esx1 (tag 5: secret)');
	});

	it('scrubs a secret that TrueNAS echoes in an error', async () => {
		server.handlers.set('iscsi.auth.create', () => {
			throw new Error('secret abcdefghijkl is too weak');
		});
		const err = await send({ action: 'auth-create', user: 'esx2', secret: 'abcdefghijkl' }).catch((e: Error) => e);
		expect((err as Error).message).not.toContain('abcdefghijkl');
		expect(audit.join('\n')).not.toContain('abcdefghijkl');
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'failed']);
	});
});
