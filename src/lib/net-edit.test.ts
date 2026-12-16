import { describe, expect, it } from 'vitest';
import { commonProblems, dependents, draftOf, draftProblems, emptyDraft, gatewayProblem, inSubnet4, isIPv4, isIPv6, lagProblems, memberOf, parseCidr, routeProblems, settingsChanged, settingsPatch, settingsProblems } from './net-edit.ts';
import type { NetInterface } from './network.ts';

const iface = (over: Partial<NetInterface> = {}): NetInterface => ({
	name: 'eno1',
	kind: 'physical',
	description: '',
	up: true,
	media: null,
	mtu: 1500,
	addresses: [],
	dhcp: false,
	parent: null,
	vlan: null,
	members: [],
	aliases: [],
	ipv4Dhcp: false,
	ipv6Auto: false,
	configuredMtu: null,
	vlanPcp: null,
	bridge: null,
	lag: null,
	...over
});

describe('addresses', () => {
	it('knows IPv4 and IPv6', () => {
		expect(['10.2.110.23', '0.0.0.0', '255.255.255.255'].every(isIPv4)).toBe(true);
		expect(['10.2.110', '256.1.1.1', '01.2.3.4', '1.2.3.4.5', ''].some(isIPv4)).toBe(false);
		expect(['::1', '2001:db8::1', 'fe80::1', '::ffff:10.0.0.1', '1:2:3:4:5:6:7:8'].every(isIPv6)).toBe(true);
		expect(['1:2:3:4:5:6:7', ':::', '1::2::3', 'g::1', '12345::1', '1:2:3:4:5:6:7:8:9'].some(isIPv6)).toBe(false);
	});

	it('parses an address with its prefix and refuses what an interface can not have', () => {
		expect(parseCidr('192.168.1.5/24')).toEqual({ type: 'INET', address: '192.168.1.5', netmask: 24 });
		expect(parseCidr('2001:db8::5/64')).toEqual({ type: 'INET6', address: '2001:db8::5', netmask: 64 });
		for (const bad of ['192.168.1.5', '192.168.1.5/33', '192.168.1.5/0', '127.0.0.1/8', '0.0.0.0/0', '224.0.0.1/24', 'fe80::1/64', '::1/128', 'host/24', '2001:db8::5/129']) expect(typeof parseCidr(bad), bad).toBe('string');
	});

	it('finds an address in a subnet', () => {
		const net = { type: 'INET' as const, address: '10.2.110.23', netmask: 24 };
		expect(inSubnet4('10.2.110.1', net)).toBe(true);
		expect(inSubnet4('10.2.111.1', net)).toBe(false);
		expect(inSubnet4('10.2.111.1', { ...net, netmask: 16 })).toBe(true);
	});
});

describe('settings', () => {
	const current = { hostname: 'file03', domain: 'ad.doman.dk', gateway4: '10.2.110.1', gateway6: '', nameservers: ['10.2.110.10', '10.2.110.11'], searchDomains: ['ad.doman.dk'] };

	it('accepts what it has now and says what is wrong otherwise', () => {
		expect(settingsProblems(current)).toEqual([]);
		expect(settingsProblems({ ...current, hostname: 'file 03' })).toHaveLength(1);
		expect(settingsProblems({ ...current, hostname: 'file03.ad' })).toHaveLength(1);
		expect(settingsProblems({ ...current, domain: '' })).toHaveLength(1);
		expect(settingsProblems({ ...current, gateway4: '10.2.110' })).toHaveLength(1);
		expect(settingsProblems({ ...current, gateway6: '10.2.110.1' })).toHaveLength(1);
		expect(settingsProblems({ ...current, nameservers: ['a', 'b'] })).toHaveLength(2);
		expect(settingsProblems({ ...current, nameservers: ['1.1.1.1', '8.8.8.8', '9.9.9.9', '8.8.4.4'] })).toHaveLength(1);
		expect(settingsProblems({ ...current, gateway4: '', nameservers: [] })).toEqual([]);
	});

	it('lists what changed and sends only that, filling the name servers from the top', () => {
		expect(settingsChanged(current, current)).toEqual([]);
		expect(settingsChanged(current, { ...current, hostname: 'file04', gateway4: '10.2.110.2' })).toEqual(['host name', 'IPv4 gateway']);
		expect(settingsPatch(current, { ...current, hostname: 'file04' })).toEqual({ hostname: 'file04' });
		expect(settingsPatch(current, { ...current, nameservers: ['1.1.1.1'] })).toEqual({ nameserver1: '1.1.1.1', nameserver2: '', nameserver3: '' });
		expect(settingsPatch(current, { ...current, gateway4: '' })).toEqual({ ipv4gateway: '' });
		expect(settingsPatch(current, { ...current, searchDomains: [] })).toEqual({ domains: [] });
		// spaces, blanks and repeats do not count as a change
		expect(settingsChanged(current, { ...current, nameservers: [' 10.2.110.10', '', '10.2.110.11', '10.2.110.11'] })).toEqual([]);
	});

	it('reads the form state from the page data', () => {
		expect(draftOf(null)).toEqual({ hostname: '', domain: '', gateway4: '', gateway6: '', nameservers: [], searchDomains: [] });
	});
});

describe('gateway', () => {
	const on = iface({ aliases: [{ type: 'INET', address: '10.2.110.23', netmask: 24 }] });
	it('must be on a network the server has an address on', () => {
		expect(gatewayProblem('10.2.110.1', [on])).toBeNull();
		expect(gatewayProblem('10.9.9.1', [on])).toMatch(/could not be reached/);
		expect(gatewayProblem('', [on])).toBeNull();
	});
	it('is not judged when an interface gets its address from DHCP', () => {
		expect(gatewayProblem('10.9.9.1', [on, iface({ name: 'eno2', ipv4Dhcp: true })])).toBeNull();
	});
});

describe('interface drafts', () => {
	it('refuses DHCP together with fixed addresses of the same family', () => {
		expect(commonProblems({ ...emptyDraft(), ipv4Dhcp: true, aliases: ['10.0.0.5/24'] })).toHaveLength(1);
		expect(commonProblems({ ...emptyDraft(), ipv4Dhcp: true, aliases: ['2001:db8::5/64'] })).toEqual([]);
		expect(commonProblems({ ...emptyDraft(), ipv6Auto: true, aliases: ['2001:db8::5/64'] })).toHaveLength(1);
	});
	it('refuses a bad address, a repeat, a wrong MTU and a long description', () => {
		expect(commonProblems({ ...emptyDraft(), aliases: ['10.0.0.5/24', '10.0.0.5/25'] })).toHaveLength(1);
		expect(commonProblems({ ...emptyDraft(), aliases: ['nope'] })).toHaveLength(1);
		for (const mtu of ['67', '9217', '15.5', 'x']) expect(commonProblems({ ...emptyDraft(), mtu }), mtu).toHaveLength(1);
		for (const mtu of ['', '68', '1500', '9216']) expect(commonProblems({ ...emptyDraft(), mtu }), mtu).toEqual([]);
		expect(commonProblems({ ...emptyDraft(), description: 'x'.repeat(201) })).toHaveLength(1);
	});
	it('checks the kind-specific parts and the name', () => {
		expect(draftProblems('vlan', { ...emptyDraft(), vlanParent: 'eno1', vlanTag: '10' }, 'vlan10')).toEqual([]);
		expect(draftProblems('vlan', { ...emptyDraft(), vlanParent: '', vlanTag: '5000' }, 'vlan10')).toHaveLength(2);
		expect(draftProblems('vlan', { ...emptyDraft(), vlanParent: 'eno1', vlanTag: '10' }, 'eth5')).toHaveLength(1);
		expect(draftProblems('bridge', { ...emptyDraft(), bridgeMembers: [] }, 'br0')).toHaveLength(1);
		expect(draftProblems('bridge', { ...emptyDraft(), bridgeMembers: ['eno2'] }, 'br0')).toEqual([]);
		expect(lagProblems({ ...emptyDraft(), lagProtocol: 'LACP', lagPorts: ['eno2'] })).toHaveLength(1);
		expect(lagProblems({ ...emptyDraft(), lagProtocol: 'FAILOVER', lagPorts: ['eno2'], hashPolicy: '', lacpduRate: '' })).toEqual([]);
		expect(lagProblems({ ...emptyDraft(), lagProtocol: 'LACP', lagPorts: ['eno2', 'eno3'], hashPolicy: '' })).toHaveLength(1);
	});
	it('sees what an interface is a part of and what is built on it', () => {
		const all = [iface({ name: 'eno1' }), iface({ name: 'eno2' }), iface({ name: 'br0', kind: 'bridge', members: ['eno2'] }), iface({ name: 'vlan5', kind: 'vlan', parent: 'eno1', vlan: 5 })];
		expect(memberOf(all, 'eno2')?.name).toBe('br0');
		expect(memberOf(all, 'eno1')).toBeNull();
		expect(dependents(all, 'eno1').map((i) => i.name)).toEqual(['vlan5']);
		expect(dependents(all, 'eno2').map((i) => i.name)).toEqual(['br0']);
	});
});

describe('routes', () => {
	const ok = { destination: '10.5.0.0/16', gateway: '10.2.110.254', description: '' };
	it('accepts a network or a host in the gateway family', () => {
		expect(routeProblems(ok)).toEqual([]);
		expect(routeProblems({ ...ok, destination: '10.5.0.9' })).toEqual([]);
		expect(routeProblems({ destination: '2001:db8::/32', gateway: '2001:db8::1', description: '' })).toEqual([]);
	});
	it('refuses the default route, mixed families and nonsense', () => {
		expect(routeProblems({ ...ok, destination: '0.0.0.0/0' })).toHaveLength(1);
		expect(routeProblems({ ...ok, destination: '::/0', gateway: '2001:db8::1' })).toHaveLength(1);
		expect(routeProblems({ ...ok, gateway: '2001:db8::1' })).toHaveLength(1);
		expect(routeProblems({ ...ok, destination: '10.5.0.0/33' })).toHaveLength(1);
		expect(routeProblems({ ...ok, destination: 'lan' })).toHaveLength(1);
		expect(routeProblems({ ...ok, gateway: '' })).toHaveLength(1);
	});
});
