import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { ifaceBlocked, parseIfaceInput, planIface, runIfaceChange, type IfaceEnv, type IfaceInput, type IfacePlan, type IfaceState, type IfaceTiming } from './interface-writes.ts';
import { isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import { emptyDraft, type InterfaceDraft } from '../net-edit.ts';
import type { NetInterface } from '../network.ts';

const nic = (name: string, over: Partial<NetInterface> = {}): NetInterface => ({
	name, kind: 'physical', description: '', up: true, media: null, mtu: 1500, addresses: [], dhcp: false, parent: null, vlan: null, members: [],
	aliases: [], ipv4Dhcp: false, ipv6Auto: false, configuredMtu: null, vlanPcp: null, bridge: null, lag: null, ...over
});
const eno1 = nic('eno1', { addresses: ['10.2.110.23/24'], aliases: [{ type: 'INET', address: '10.2.110.23', netmask: 24 }] });
const eno2 = nic('eno2');
const eno3 = nic('eno3');
const state = (over: Partial<IfaceState> = {}): IfaceState => ({ interfaces: [eno1, eno2, eno3], problems: [], inUse: ['10.2.110.23'], pending: false, host: 'file03.ad.doman.dk', canSetHost: true, ...over });
const draft = (over: Partial<InterfaceDraft> = {}): InterfaceDraft => ({ ...emptyDraft(), ...over });
const update = (name: string, d: Partial<InterfaceDraft>, extra: { acceptRisk?: boolean; newHost?: string } = {}): IfaceInput => parseIfaceInput({ action: 'iface-update', name, draft: draft(d), ...extra });

describe('input', () => {
	it('takes only the keys of the action and a draft of known fields', () => {
		expect(parseIfaceInput({ action: 'iface-delete', name: 'vlan5', confirm: 'vlan5' })).toMatchObject({ action: 'iface-delete', name: 'vlan5', acceptRisk: false, newHost: '' });
		expect(() => parseIfaceInput({ action: 'iface-delete', name: 'vlan5', confirm: 'vlan5', force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseIfaceInput({ action: 'iface-update', name: 'eno1', draft: { description: 'x', failover_group: 1 } })).toThrow(/Not accepted here: failover_group/);
		expect(() => parseIfaceInput({ action: 'iface-update', name: 'eno1', draft: { lagProtocol: 'MAGIC' } })).toThrow(/Unknown bond protocol/);
		expect(() => parseIfaceInput({ action: 'iface-update', name: '../eno1', draft: {} })).toThrow(/Pick an interface/);
		expect(() => parseIfaceInput({ action: 'iface-create', kind: 'physical', name: 'eno9', draft: {} })).toThrow(/Pick what to make/);
		expect(() => parseIfaceInput({ action: 'iface-reboot' })).toThrow(/Unknown interface action/);
	});
});

describe('what stops an interface change', () => {
	const risk = { acceptRisk: true };
	it('stops when the state could not be read or changes are already staged', () => {
		expect(ifaceBlocked(update('eno2', { description: 'x' }), state({ problems: ['Interfaces: boom'] }))).toMatch(/could not be read/);
		expect(ifaceBlocked(update('eno2', { description: 'x' }), state({ pending: null }))).toMatch(/whether network changes are already waiting/);
		expect(ifaceBlocked(update('eno2', { description: 'x' }), state({ pending: true }))).toMatch(/already holds network changes/);
	});
	it('lets a description change go without a tick, and anything else needs it', () => {
		expect(ifaceBlocked(update('eno2', { description: 'spare' }), state())).toBeNull();
		expect(ifaceBlocked(update('eno2', { aliases: ['10.9.0.5/24'] }), state())).toMatch(/Tick the box/);
		expect(ifaceBlocked(update('eno2', { aliases: ['10.9.0.5/24'] }, risk), state())).toBeNull();
		expect(ifaceBlocked(update('eno2', {}), state())).toMatch(/Nothing to change/);
	});
	it('refuses an address that is already in use and bad values', () => {
		expect(ifaceBlocked(update('eno2', { aliases: ['10.2.110.23/24'] }, risk), state())).toMatch(/already an address of this server/);
		expect(ifaceBlocked(update('eno2', { aliases: ['10.9.0.5/24'], ipv4Dhcp: true }, risk), state())).toMatch(/not both/);
		expect(ifaceBlocked(update('eno2', { mtu: '99999' }, risk), state())).toMatch(/MTU/);
		expect(ifaceBlocked(update('eno9', { description: 'x' }), state())).toMatch(/not an interface/);
	});
	it('keeps its own addresses even when they show in use', () => {
		expect(ifaceBlocked(update('eno1', { aliases: ['10.2.110.23/24', '10.2.110.24/24'], description: 'x' }, { acceptRisk: true }), state({ host: 'file03.ad.doman.dk' }))).toBeNull();
	});
	it('needs the new address when the change takes away the one Remora uses, and only then', () => {
		const lose = { aliases: ['10.2.111.23/24'] };
		const s = state({ host: '10.2.110.23' });
		expect(ifaceBlocked(update('eno1', lose, risk), s)).toMatch(/takes away 10.2.110.23/);
		expect(ifaceBlocked(update('eno1', lose, { ...risk, newHost: '10.2.111.23' }), s)).toBeNull();
		expect(ifaceBlocked(update('eno1', lose, { ...risk, newHost: '10.2.111.99' }), s)).toMatch(/not an address this interface will have/);
		expect(ifaceBlocked(update('eno1', lose, { ...risk, newHost: 'file03.example.com' }), s)).toBeNull();
		expect(ifaceBlocked(update('eno1', lose, { ...risk, newHost: '10.2.111.23' }), state({ host: '10.2.110.23', canSetHost: false }))).toMatch(/not on the Servers page/);
		// reached by name: nothing is known, so a new address is not asked for, and one that is given is refused as pointless
		expect(ifaceBlocked(update('eno1', lose, risk), state())).toBeNull();
		expect(ifaceBlocked(update('eno1', lose, { ...risk, newHost: '10.2.111.23' }), state())).toMatch(/only for a change that takes away/);
	});
	it('refuses addresses on a port that belongs to a bridge or bond', () => {
		const br0 = nic('br0', { kind: 'bridge', members: ['eno2'] });
		expect(ifaceBlocked(update('eno2', { aliases: ['10.9.0.5/24'] }, risk), state({ interfaces: [eno1, eno2, br0] }))).toMatch(/part of br0/);
	});
});

describe('what stops making and deleting', () => {
	const risk = { acceptRisk: true };
	const create = (kind: string, name: string, d: Partial<InterfaceDraft>, extra: object = risk) => parseIfaceInput({ action: 'iface-create', kind, name, draft: draft(d), ...extra });
	it('makes a VLAN on a free tag and refuses a repeat', () => {
		expect(ifaceBlocked(create('vlan', 'vlan10', { vlanParent: 'eno2', vlanTag: '10' }), state())).toBeNull();
		expect(ifaceBlocked(create('vlan', 'vlan10', { vlanParent: 'eno2', vlanTag: '10' }, {}), state())).toMatch(/Tick the box/);
		const have = nic('vlan10', { kind: 'vlan', parent: 'eno2', vlan: 10 });
		expect(ifaceBlocked(create('vlan', 'vlan11', { vlanParent: 'eno2', vlanTag: '10' }), state({ interfaces: [eno1, eno2, have] }))).toMatch(/already VLAN 10/);
		expect(ifaceBlocked(create('vlan', 'vlan10', { vlanParent: 'eno2', vlanTag: '20' }), state({ interfaces: [eno1, eno2, have] }))).toMatch(/already an interface called vlan10/);
		expect(ifaceBlocked(create('vlan', 'eth5', { vlanParent: 'eno2', vlanTag: '10' }), state())).toMatch(/The name is vlan/);
		expect(ifaceBlocked(create('vlan', 'vlan10', { vlanParent: 'nope', vlanTag: '10' }), state())).toMatch(/not an interface/);
		expect(ifaceBlocked(create('vlan', 'vlan10', { vlanParent: 'eno2', vlanTag: '10' }, { acceptRisk: true, newHost: '1.2.3.4' }), state())).toMatch(/does not move/);
	});
	it('makes a bridge or a bond only of ports without addresses that are not taken', () => {
		expect(ifaceBlocked(create('bridge', 'br0', { bridgeMembers: ['eno2'] }), state())).toBeNull();
		expect(ifaceBlocked(create('bridge', 'br0', { bridgeMembers: ['eno1'] }), state())).toMatch(/has addresses of its own/);
		expect(ifaceBlocked(create('lag', 'bond0', { lagProtocol: 'LACP', lagPorts: ['eno2', 'eno3'], hashPolicy: 'LAYER2+3', lacpduRate: 'SLOW' }), state())).toBeNull();
		const br0 = nic('br0', { kind: 'bridge', members: ['eno2'] });
		expect(ifaceBlocked(create('lag', 'bond0', { lagProtocol: 'FAILOVER', lagPorts: ['eno2', 'eno3'] }), state({ interfaces: [eno1, eno2, eno3, br0] }))).toMatch(/already part of br0/);
		expect(ifaceBlocked(create('bridge', 'br1', { bridgeMembers: ['br0'] }), state({ interfaces: [eno1, eno2, eno3, br0] }))).toMatch(/can not hold a bridge/);
	});
	it('deletes only a VLAN, bridge or bond that nothing runs on, with its name typed', () => {
		const vlan = nic('vlan10', { kind: 'vlan', parent: 'eno2', vlan: 10 });
		const on = nic('vlan20', { kind: 'vlan', parent: 'vlan10', vlan: 20 });
		const del = (name: string, confirm = name, extra: object = risk) => parseIfaceInput({ action: 'iface-delete', name, confirm, ...extra });
		expect(ifaceBlocked(del('vlan10'), state({ interfaces: [eno1, eno2, vlan] }))).toBeNull();
		expect(ifaceBlocked(del('vlan10', 'x'), state({ interfaces: [eno1, eno2, vlan] }))).toMatch(/Type the interface name/);
		expect(ifaceBlocked(del('vlan10', 'vlan10', {}), state({ interfaces: [eno1, eno2, vlan] }))).toMatch(/Tick the box/);
		expect(ifaceBlocked(del('eno2'), state())).toMatch(/never a physical port/);
		expect(ifaceBlocked(del('vlan10'), state({ interfaces: [eno1, eno2, vlan, on] }))).toMatch(/vlan20 runs on vlan10/);
	});
	it('wants a new address for the delete of the interface that carries Remora', () => {
		const br0 = nic('br0', { kind: 'bridge', members: ['eno2'], addresses: ['10.2.110.23/24'], aliases: [{ type: 'INET', address: '10.2.110.23', netmask: 24 }] });
		const s = state({ interfaces: [eno2, br0], host: '10.2.110.23' });
		expect(ifaceBlocked(parseIfaceInput({ action: 'iface-delete', name: 'br0', confirm: 'br0', acceptRisk: true }), s)).toMatch(/takes away 10.2.110.23/);
	});
});

describe('the call', () => {
	it('sends only what differs on an update and everything the kind has on a create', () => {
		const p = planIface(update('eno1', { aliases: ['10.2.110.23/24', '10.2.110.24/24'], mtu: '9000' }), [eno1], 'file03');
		expect(p.stage).toEqual({ method: 'interface.update', params: ['eno1', { aliases: [{ type: 'INET', address: '10.2.110.23', netmask: 24 }, { type: 'INET', address: '10.2.110.24', netmask: 24 }], mtu: 9000 }] });
		expect(p.target).toBe('change interface eno1 on file03: addresses 10.2.110.23/24, 10.2.110.24/24; MTU');
		const v = planIface(parseIfaceInput({ action: 'iface-create', kind: 'vlan', name: 'vlan10', draft: draft({ vlanParent: 'eno2', vlanTag: '10', aliases: ['10.9.0.5/24'] }) }), [eno2], 'file03');
		expect(v.stage).toEqual({ method: 'interface.create', params: [{ name: 'vlan10', type: 'VLAN', aliases: [{ type: 'INET', address: '10.9.0.5', netmask: 24 }], vlan_parent_interface: 'eno2', vlan_tag: 10 }] });
		const b = planIface(parseIfaceInput({ action: 'iface-create', kind: 'lag', name: 'bond0', draft: draft({ lagProtocol: 'LACP', lagPorts: ['eno2', 'eno3'] }) }), [eno2, eno3], 'file03');
		expect(b.stage.params[0]).toEqual({ name: 'bond0', type: 'LINK_AGGREGATION', lag_protocol: 'LACP', lag_ports: ['eno2', 'eno3'], xmit_hash_policy: 'LAYER2+3', lacpdu_rate: 'SLOW' });
		const d = planIface(parseIfaceInput({ action: 'iface-delete', name: 'vlan10', confirm: 'vlan10' }), [], 'file03');
		expect(d.stage).toEqual({ method: 'interface.delete', params: ['vlan10'] });
	});
	it('never carries a field the form does not own', () => {
		const p = planIface(update('eno1', { description: 'x', aliases: ['10.2.110.30/24'], ipv4Dhcp: false, mtu: '1400' }), [eno1], 'f');
		const keys = Object.keys(p.stage.params[1] as object);
		for (const k of keys) expect(['description', 'ipv4_dhcp', 'ipv6_auto', 'aliases', 'mtu']).toContain(k);
		expect(JSON.stringify(p.stage.params)).not.toMatch(/failover|fec_mode|name"/);
	});
	it('reads the change back from the interfaces', () => {
		const p = planIface(update('eno1', { aliases: ['10.2.110.99/24'] }), [eno1], 'f');
		expect(p.expect([eno1])).toMatch(/does not have the addresses/);
		expect(p.expect([nic('eno1', { aliases: [{ type: 'INET', address: '10.2.110.99', netmask: 24 }] })])).toBeNull();
		expect(p.expect([])).toMatch(/not there/);
		const d = planIface(parseIfaceInput({ action: 'iface-delete', name: 'eno5', confirm: 'eno5' }), [], 'f');
		expect(d.expect([])).toBeNull();
		expect(d.expect([nic('eno5')])).toMatch(/still there/);
	});
});

describe('the run, against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	const timing: IfaceTiming = { checkinSeconds: 90, reconnectMs: 100, verifyMs: 50, pollMs: 1 };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];
	let pending: boolean;

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		pending = false;
		for (const m of ['interface.update', 'interface.create', 'interface.delete']) server.handlers.set(m, () => { pending = true; return null; });
		server.handlers.set('interface.commit', () => { pending = false; return null; });
		server.handlers.set('interface.checkin', () => null);
		server.handlers.set('interface.rollback', () => { pending = false; return null; });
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

	const plan = (): IfacePlan => planIface(update('eno1', { aliases: ['10.2.110.99/24'] }, { acceptRisk: true, newHost: '' }), [eno1], 'file03');
	const goodRead = [nic('eno1', { aliases: [{ type: 'INET', address: '10.2.110.99', netmask: 24 }] })];
	const env = (over: Partial<IfaceEnv> = {}, calls: string[] = []): IfaceEnv => ({
		hasPending: async () => pending,
		toBeRemoved: async () => [],
		currentHost: 'file03.ad.doman.dk',
		setHost: async (h) => { calls.push(`host:${h}`); },
		writerReady: async () => writer,
		readInterfaces: async () => goodRead,
		sleep: async () => {},
		now: (() => { let t = 0; return () => (t += 20); })(),
		...over
	});
	const methods = () => server.calls.map((c) => c.method).filter((m) => m.startsWith('interface.'));

	it('stages, commits with the roll-back timer, then confirms', async () => {
		await runIfaceChange(writer, actor, plan(), env(), timing);
		expect(methods()).toEqual(['interface.update', 'interface.commit', 'interface.checkin']);
		expect(server.calls.find((c) => c.method === 'interface.commit')!.params).toEqual([{ rollback: true, checkin_timeout: 90 }]);
		const targets = audit.map((l) => JSON.parse(l.slice(8))).filter((e) => e.outcome === 'requested').map((e) => e.target as string);
		expect(targets[0]).toBe('change interface eno1 on file03: addresses 10.2.110.99/24');
		expect(targets[1]).toMatch(/apply the network change \(change interface eno1\); TrueNAS undoes the change by itself about 90 seconds/);
		expect(targets[2]).toBe('confirm the network change (change interface eno1)');
	});

	it('refuses to start while changes are already staged', async () => {
		pending = true;
		await expect(runIfaceChange(writer, actor, plan(), env(), timing)).rejects.toThrow(/already holds network changes/);
		expect(methods()).toEqual([]);
	});

	it('discards the staged change and does not apply it when it would wipe the gateway or name servers', async () => {
		await expect(runIfaceChange(writer, actor, plan(), env({ toBeRemoved: async () => ['ipv4gateway'] }), timing)).rejects.toThrow(/clear ipv4gateway/);
		expect(methods()).toEqual(['interface.update', 'interface.rollback']);
	});

	it('does not confirm, and says TrueNAS goes back, when Remora cannot reach the server', async () => {
		await expect(runIfaceChange(writer, actor, plan(), env({ writerReady: async () => { throw new Error('the write connection did not come back'); } }), timing)).rejects.toThrow(/TrueNAS undoes the change by itself about 90 seconds/);
		expect(methods()).toEqual(['interface.update', 'interface.commit']);
	});

	it('does not confirm when the interface does not read back right', async () => {
		await expect(runIfaceChange(writer, actor, plan(), env({ readInterfaces: async () => [eno1] }), timing)).rejects.toThrow(/did not read back right/);
		expect(methods()).not.toContain('interface.checkin');
	});

	it('follows the server to its new address and puts the old one back on failure', async () => {
		const p = { ...plan(), newHost: '10.2.110.99' };
		const calls: string[] = [];
		await runIfaceChange(writer, actor, p, env({}, calls), timing);
		expect(calls).toEqual(['host:10.2.110.99']);
		expect(methods()).toContain('interface.checkin');
		const back: string[] = [];
		await expect(runIfaceChange(writer, actor, p, env({ writerReady: async () => { throw new Error('nope'); } }, back), timing)).rejects.toThrow(/went back to the old address/);
		expect(back).toEqual(['host:10.2.110.99', 'host:file03.ad.doman.dk']);
	});

	it('discards when TrueNAS refuses the staging', async () => {
		server.handlers.set('interface.update', () => { pending = true; throw new Error('boom'); });
		await expect(runIfaceChange(writer, actor, plan(), env(), timing)).rejects.toThrow();
		expect(methods()).toEqual(['interface.update', 'interface.rollback']);
	});
});

describe('allowlist', () => {
	it('lists the interface writes on the write connection only, and not what Remora never sends', () => {
		for (const m of ['interface.cancel_rollback', 'interface.save_default_route', 'interface.save_default_route', 'interface.xmit_hash_policy_choices']) expect(isWriteMethod(m), m).toBe(false);
	});
});
