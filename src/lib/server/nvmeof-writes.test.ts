import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NvmeChoices, NvmeResponse } from '../nvmeof.ts';
import { setAuditSink } from './audit.ts';
import { toNvme } from './nvmeof.ts';
import { nvmeBlocked, parseNvmeInput, runNvme, type NvmeContext, type NvmeInput } from './nvmeof-writes.ts';
import { InputError } from './shares.ts';
import { raw } from './testing/nvme-state.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { isWriteMethod } from './truenas/allowlist.ts';
import { Writer } from './writer.ts';

const state = (o?: Parameters<typeof raw>[0]): NvmeResponse => toNvme(raw(o));
const choices: NvmeChoices = { zvols: { 'zvol/tank/vm1': 'vm1', 'zvol/tank/new': 'new', 'zvol/tank/other': 'other' }, addresses: ['10.2.110.23', '10.2.110.24', '10.2.110.25'] };
const ctx = (o: Partial<NvmeContext> = {}): NvmeContext => ({ choices, ...o });
const blocked = (input: unknown, s = state(), c = ctx()) => nvmeBlocked(parseNvmeInput(input), s, c);
const host2 = 'nqn.2014-08.org.nvmexpress:uuid:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

describe('parseNvmeInput', () => {
	it('refuses unknown actions and any key the action does not know', () => {
		expect(() => parseNvmeInput({ action: 'global-update' })).toThrow(/Unknown NVMe-oF action/);
		expect(() => parseNvmeInput(null)).toThrow(InputError);
		expect(() => parseNvmeInput({ action: 'subsys-delete', id: 1, confirm: 'x', force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseNvmeInput({ action: 'ns-delete', id: 1, confirm: 'x', remove: true })).toThrow(/Not accepted here: remove/);
		expect(() => parseNvmeInput({ action: 'host-create', nqn: 'nqn.2014-08.org.x:a', dhchap_key: 'DHHC-1:00:x' })).toThrow(/Not accepted here: dhchap_key/);
		expect(() => parseNvmeInput({ action: 'subsys-create', name: 'a', subnqn: 'nqn.x', qid_max: 4 })).toThrow(/Not accepted here: subnqn, qid_max/);
		expect(() => parseNvmeInput({ action: 'port-create', address: '10.0.0.1', trtype: 'RDMA' })).toThrow(/Not accepted here: trtype/);
		expect(() => parseNvmeInput({ action: 'ns-create', subsys: 1, type: 'ZVOL', path: 'zvol/a/b', nsid: 9 })).toThrow(/Not accepted here: nsid/);
	});

	it('checks types', () => {
		expect(() => parseNvmeInput({ action: 'subsys-delete', id: '1' })).toThrow(/whole number/);
		expect(() => parseNvmeInput({ action: 'subsys-create', name: 'a', allowAnyHost: 'yes' })).toThrow(/true or false/);
		expect(() => parseNvmeInput({ action: 'ns-create', subsys: 1, type: 'TAPE', path: 'x' })).toThrow(/ZVOL or FILE/);
		expect(() => parseNvmeInput({ action: 'ns-update', id: 1 })).toThrow(/enabled must be true or false/);
		expect(() => parseNvmeInput({ action: 'port-create', address: '10.0.0.1', port: '4420' })).toThrow(/whole number/);
	});

	it('trims names, and defaults to closed subsystems and the usual port', () => {
		expect(parseNvmeInput({ action: 'subsys-create', name: ' vm2 ' })).toEqual({ action: 'subsys-create', name: 'vm2', allowAnyHost: false });
		expect(parseNvmeInput({ action: 'port-create', address: '10.0.0.1' })).toMatchObject({ port: 4420, enabled: true });
	});
});

describe('subsystems', () => {
	it('creates one with a free, valid name', () => {
		expect(blocked({ action: 'subsys-create', name: 'new' })).toBeNull();
		expect(blocked({ action: 'subsys-create', name: 'VM1' })).toMatch(/already a subsystem/);
		expect(blocked({ action: 'subsys-create', name: 'bad name' })).toMatch(/Use letters/);
		expect(blocked({ action: 'subsys-create', name: '' })).toMatch(/name/i);
	});

	it('closing an open subsystem with outside hosts connected needs the tick', () => {
		const open = state({ subsystems: [{ id: 2, name: 'scratch', subnqn: 'nqn.x:scratch', allow_any_host: true }], hosts: [], hostLinks: [], portLinks: [], namespaces: [], sessions: [{ subsys_id: 2, port_id: 1, hostnqn: 'nqn.2014-08.org.z:stranger' }] });
		expect(blocked({ action: 'subsys-update', id: 2, allowAnyHost: false }, open)).toMatch(/would cut off 1 connected host/);
		expect(blocked({ action: 'subsys-update', id: 2, allowAnyHost: false, acceptDisconnect: true }, open)).toBeNull();
		expect(blocked({ action: 'subsys-update', id: 1, allowAnyHost: true })).toBeNull();
		expect(blocked({ action: 'subsys-update', id: 1, name: 'vm1' })).toMatch(/Nothing to change/);
		expect(blocked({ action: 'subsys-update', id: 1, name: 'scratch' })).toMatch(/already a subsystem/);
		expect(blocked({ action: 'subsys-update', id: 99, name: 'x' })).toMatch(/no such subsystem/);
	});

	it('deletes only an empty, idle one and only with its name typed', () => {
		const empty = state({ subsystems: [{ id: 3, name: 'idle', subnqn: 'nqn.x:idle' }], namespaces: [], portLinks: [], hostLinks: [], sessions: [] });
		expect(blocked({ action: 'subsys-delete', id: 3, confirm: 'nope' }, empty)).toMatch(/Type the subsystem's name/);
		expect(blocked({ action: 'subsys-delete', id: 3, confirm: 'idle' }, empty)).toBeNull();
		expect(blocked({ action: 'subsys-delete', id: 1, confirm: 'vm1' })).toMatch(/1 connected host/);
		expect(blocked({ action: 'subsys-delete', id: 2, confirm: 'scratch' })).toMatch(/still holds 1 namespace/);
		const noNs = state({ namespaces: [], sessions: [] });
		expect(blocked({ action: 'subsys-delete', id: 1, confirm: 'vm1' }, noNs)).toMatch(/offered on 1 port/);
	});
});

describe('namespaces', () => {
	it('takes an offered zvol that nothing uses', () => {
		expect(blocked({ action: 'ns-create', subsys: 2, type: 'ZVOL', path: 'zvol/tank/new' })).toBeNull();
		expect(blocked({ action: 'ns-create', subsys: 2, type: 'ZVOL', path: 'zvol/tank/missing' })).toMatch(/not a zvol TrueNAS offers/);
		expect(blocked({ action: 'ns-create', subsys: 2, type: 'ZVOL', path: 'zvol/tank/vm1' })).toMatch(/already a namespace of vm1/);
		expect(blocked({ action: 'ns-create', subsys: 9, type: 'ZVOL', path: 'zvol/tank/new' })).toMatch(/no such subsystem/);
	});

	it('takes a new file in a dataset, of a sane size, that is not in use anywhere', () => {
		const file = { action: 'ns-create', subsys: 1, type: 'FILE', path: '/mnt/tank/nvme/new.img', filesize: 2 ** 30 };
		expect(blocked(file, state(), ctx({ path: 'free' }))).toBeNull();
		expect(blocked(file, state(), ctx({ path: 'exists' }))).toMatch(/already exists/);
		expect(blocked(file, state(), ctx({ path: 'no-folder' }))).toMatch(/folder .* does not exist/);
		expect(blocked(file, state(), ctx())).toMatch(/Could not check/);
		expect(blocked({ ...file, path: '/mnt/tank/new.img' }, state(), ctx({ path: 'free' }))).toMatch(/dataset below the pool/);
		expect(blocked({ ...file, path: '/etc/passwd' }, state(), ctx({ path: 'free' }))).toMatch(/under \/mnt/);
		expect(blocked({ ...file, path: '/mnt/tank/nvme/scratch.img' }, state(), ctx({ path: 'free' }))).toMatch(/already a namespace/);
		expect(blocked(file, state(), ctx({ path: 'free', iscsiBackings: ['/mnt/tank/nvme/new.img'] }))).toMatch(/already an iSCSI extent/);
		expect(blocked({ ...file, filesize: 100 }, state(), ctx({ path: 'free' }))).toMatch(/between 1 MiB and 64 TiB/);
		expect(blocked({ ...file, filesize: 2 ** 30 + 1 }, state(), ctx({ path: 'free' }))).toMatch(/multiple of 4096/);
	});

	it('switching one off or removing it while hosts are connected needs the tick', () => {
		expect(blocked({ action: 'ns-update', id: 10, enabled: false })).toMatch(/would cut off 1 connected host on vm1/);
		expect(blocked({ action: 'ns-update', id: 10, enabled: false, acceptDisconnect: true })).toBeNull();
		expect(blocked({ action: 'ns-update', id: 11, enabled: true })).toBeNull();
		expect(blocked({ action: 'ns-update', id: 10, enabled: true })).toMatch(/Nothing to change/);
		expect(blocked({ action: 'ns-delete', id: 10, confirm: 'vm1' })).toMatch(/would cut off/);
		expect(blocked({ action: 'ns-delete', id: 10, confirm: 'vm1', acceptDisconnect: true })).toBeNull();
		expect(blocked({ action: 'ns-delete', id: 11, confirm: 'wrong' })).toMatch(/Type the subsystem's name \(scratch\)/);
		expect(blocked({ action: 'ns-delete', id: 11, confirm: 'scratch' })).toBeNull();
	});
});

describe('ports, hosts and the links', () => {
	it('creates a TCP port on an offered address that is not taken', () => {
		expect(blocked({ action: 'port-create', address: '10.2.110.25' })).toBeNull();
		expect(blocked({ action: 'port-create', address: '10.9.9.9' })).toMatch(/not an address TrueNAS offers/);
		expect(blocked({ action: 'port-create', address: '10.2.110.23' })).toMatch(/already a port on 10\.2\.110\.23:4420/);
		expect(blocked({ action: 'port-create', address: '10.2.110.23', port: 4421 })).toBeNull();
		expect(blocked({ action: 'port-create', address: '10.2.110.25', port: 70000 })).toMatch(/1 to 65535/);
	});

	it('switching a port off with hosts on it needs the tick, and deleting one needs it empty', () => {
		expect(blocked({ action: 'port-update', id: 1, enabled: false })).toMatch(/would cut off 1 connected host/);
		expect(blocked({ action: 'port-update', id: 1, enabled: false, acceptDisconnect: true })).toBeNull();
		expect(blocked({ action: 'port-update', id: 2, enabled: true })).toBeNull();
		expect(blocked({ action: 'port-update', id: 2, enabled: false })).toMatch(/Nothing to change/);
		expect(blocked({ action: 'port-delete', id: 1 })).toMatch(/offers vm1/);
		expect(blocked({ action: 'port-delete', id: 2 })).toBeNull();
	});

	it('validates a host NQN and refuses a duplicate', () => {
		expect(blocked({ action: 'host-create', nqn: 'nqn.2014-08.org.nvmexpress:uuid:12345678-1234-1234-1234-123456789012' })).toBeNull();
		expect(blocked({ action: 'host-create', nqn: 'nqn.2014-13.org.x:a' })).toMatch(/looks like nqn/);
		expect(blocked({ action: 'host-create', nqn: 'iqn.1998-01.com.vmware:esx1' })).toMatch(/looks like nqn/);
		expect(blocked({ action: 'host-create', nqn: 'nqn.2014-08.org.x:has space' })).toMatch(/looks like nqn/);
		expect(blocked({ action: 'host-create', nqn: host2 })).toMatch(/already listed/);
		expect(blocked({ action: 'host-create', nqn: '' })).toMatch(/NQN/);
	});

	it('deletes a host only when nothing allows it and it is not connected', () => {
		expect(blocked({ action: 'host-delete', id: 2 })).toBeNull();
		expect(blocked({ action: 'host-delete', id: 1 })).toMatch(/allowed on vm1/);
		const connectedOnly = state({ hostLinks: [] });
		expect(blocked({ action: 'host-delete', id: 1 }, connectedOnly)).toMatch(/is connected right now/);
	});

	it('allows a host once, offers a subsystem on a port once', () => {
		expect(blocked({ action: 'host-allow', host: 2, subsys: 1 })).toBeNull();
		expect(blocked({ action: 'host-allow', host: 1, subsys: 1 })).toMatch(/already allowed/);
		expect(blocked({ action: 'host-allow', host: 9, subsys: 1 })).toMatch(/no such host/);
		expect(blocked({ action: 'port-offer', port: 2, subsys: 1 })).toBeNull();
		expect(blocked({ action: 'port-offer', port: 1, subsys: 1 })).toMatch(/already offered/);
		expect(blocked({ action: 'port-offer', port: 9, subsys: 1 })).toMatch(/no such port/);
	});

	it('taking a connected host off the list or a subsystem off its port needs the tick', () => {
		expect(blocked({ action: 'host-disallow', link: 60 })).toMatch(/would cut off 1 connected host on vm1/);
		expect(blocked({ action: 'host-disallow', link: 60, acceptDisconnect: true })).toBeNull();
		expect(blocked({ action: 'host-disallow', link: 99 })).toMatch(/no such permission/);
		expect(blocked({ action: 'port-withdraw', link: 50 })).toMatch(/would cut off/);
		expect(blocked({ action: 'port-withdraw', link: 50, acceptDisconnect: true })).toBeNull();
		// an open subsystem lets a listed host straight back in
		const open = state({ subsystems: [{ id: 1, name: 'vm1', subnqn: 'nqn.x:vm1', allow_any_host: true }] });
		expect(blocked({ action: 'host-disallow', link: 60 }, open)).toBeNull();
	});
});

describe('nothing is changed from a picture that could not be read', () => {
	it('refuses every action', () => {
		const partial = state({ problems: ['Ports: boom'] });
		expect(blocked({ action: 'subsys-create', name: 'x' }, partial)).toMatch(/could not be read completely/);
		expect(blocked({ action: 'port-delete', id: 2 }, partial)).toMatch(/Ports: boom/);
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
		for (const k of ['subsys', 'namespace', 'port', 'host', 'host_subsys', 'port_subsys']) for (const m of ['create', 'update', 'delete']) server.handlers.set(`nvmet.${k}.${m}`, () => (m === 'delete' ? true : { id: 77 }));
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

	const send = (input: unknown, s = state()) => runNvme(writer, actor, parseNvmeInput(input) as NvmeInput, s);
	const last = () => server.calls.at(-1);

	it('creates a subsystem with a name and the open flag only', async () => {
		await send({ action: 'subsys-create', name: 'vm2' });
		expect(last()).toEqual({ method: 'nvmet.subsys.create', params: [{ name: 'vm2', allow_any_host: false }] });
		await send({ action: 'subsys-create', name: 'lab', allowAnyHost: true });
		expect(last()).toEqual({ method: 'nvmet.subsys.create', params: [{ name: 'lab', allow_any_host: true }] });
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'ok', 'requested', 'ok']);
		expect(audit.at(-1)).toContain('create subsystem lab (open to any host)');
	});

	it('sends only the fields that changed on a subsystem update', async () => {
		await send({ action: 'subsys-update', id: 1, name: 'vm1', allowAnyHost: true });
		expect(last()).toEqual({ method: 'nvmet.subsys.update', params: [1, { allow_any_host: true }] });
		await send({ action: 'subsys-update', id: 1, name: 'renamed' });
		expect(last()).toEqual({ method: 'nvmet.subsys.update', params: [1, { name: 'renamed' }] });
	});

	it('deletes with the id alone: never force, never remove', async () => {
		await send({ action: 'subsys-delete', id: 2, confirm: 'scratch' });
		expect(last()).toEqual({ method: 'nvmet.subsys.delete', params: [2] });
		await send({ action: 'ns-delete', id: 10, confirm: 'vm1', acceptDisconnect: true });
		expect(last()).toEqual({ method: 'nvmet.namespace.delete', params: [10] });
		expect(audit.at(-1)).toContain('the zvol or file is kept');
		await send({ action: 'port-delete', id: 2 });
		expect(last()).toEqual({ method: 'nvmet.port.delete', params: [2] });
		await send({ action: 'host-delete', id: 2 });
		expect(last()).toEqual({ method: 'nvmet.host.delete', params: [2] });
		await send({ action: 'host-disallow', link: 60 });
		expect(last()).toEqual({ method: 'nvmet.host_subsys.delete', params: [60] });
		await send({ action: 'port-withdraw', link: 50 });
		expect(last()).toEqual({ method: 'nvmet.port_subsys.delete', params: [50] });
	});

	it('creates namespaces with only the fields it builds', async () => {
		await send({ action: 'ns-create', subsys: 2, type: 'ZVOL', path: 'zvol/tank/new' });
		expect(last()).toEqual({ method: 'nvmet.namespace.create', params: [{ subsys_id: 2, device_type: 'ZVOL', device_path: 'zvol/tank/new', enabled: true }] });
		await send({ action: 'ns-create', subsys: 2, type: 'FILE', path: '/mnt/tank/nvme/f.img', filesize: 2 ** 30 });
		expect(last()).toEqual({ method: 'nvmet.namespace.create', params: [{ subsys_id: 2, device_type: 'FILE', device_path: '/mnt/tank/nvme/f.img', filesize: 2 ** 30, enabled: true }] });
		for (const c of server.calls.filter((x) => x.method === 'nvmet.namespace.create')) expect(JSON.stringify(c.params)).not.toMatch(/nsid|device_uuid|device_nguid/);
	});

	it('switches a namespace and a port on or off with the flag only', async () => {
		await send({ action: 'ns-update', id: 11, enabled: true });
		expect(last()).toEqual({ method: 'nvmet.namespace.update', params: [11, { enabled: true }] });
		await send({ action: 'port-update', id: 1, enabled: false, acceptDisconnect: true });
		expect(last()).toEqual({ method: 'nvmet.port.update', params: [1, { enabled: false }] });
	});

	it('creates TCP ports, hosts with their NQN only, and the two kinds of link', async () => {
		await send({ action: 'port-create', address: '10.2.110.25', port: 4421 });
		expect(last()).toEqual({ method: 'nvmet.port.create', params: [{ addr_trtype: 'TCP', addr_traddr: '10.2.110.25', addr_trsvcid: 4421, enabled: true }] });
		await send({ action: 'host-create', nqn: 'nqn.2014-08.org.x:newhost' });
		expect(last()).toEqual({ method: 'nvmet.host.create', params: [{ hostnqn: 'nqn.2014-08.org.x:newhost' }] });
		await send({ action: 'host-allow', host: 2, subsys: 1 });
		expect(last()).toEqual({ method: 'nvmet.host_subsys.create', params: [{ host_id: 2, subsys_id: 1 }] });
		await send({ action: 'port-offer', port: 2, subsys: 1 });
		expect(last()).toEqual({ method: 'nvmet.port_subsys.create', params: [{ port_id: 2, subsys_id: 1 }] });
		expect(JSON.stringify(server.calls)).not.toMatch(/dhchap|RDMA/);
	});
});
