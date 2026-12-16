/**
 * The rules for changing a server's network settings (user's OK 2026-12-16: host name, domain, DNS and gateways; interface addresses and DHCP; VLANs,
 * bonds and bridges; static routes). Pure, so the form and the server check exactly the same things (`server/network-writes.ts` runs them again
 * against a freshly read state). Nothing here talks to TrueNAS.
 */
import type { InterfaceParam } from './api/extra.ts';
import type { NetInterface, NetSettings, StaticRoute } from './network.ts';

// ---- addresses ------------------------------------------------------------------------------------------------------------

export function isIPv4(text: string): boolean {
	const parts = text.split('.');
	return parts.length === 4 && parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
}

export function isIPv6(text: string): boolean {
	if (!/^[0-9A-Fa-f:.]+$/.test(text) || text.includes(':::')) return false;
	const halves = text.split('::');
	if (halves.length > 2) return false;
	const groups = (s: string): string[] | null => {
		if (s === '') return [];
		const parts = s.split(':');
		const last = parts[parts.length - 1]!;
		if (last.includes('.')) {
			if (!isIPv4(last)) return null;
			parts.splice(parts.length - 1, 1, '0', '0');
		}
		return parts.every((p) => /^[0-9A-Fa-f]{1,4}$/.test(p)) ? parts : null;
	};
	const head = groups(halves[0]!);
	const tail = halves.length === 2 ? groups(halves[1]!) : [];
	if (!head || !tail) return false;
	return halves.length === 2 ? head.length + tail.length <= 7 : head.length === 8;
}

export const isIpAddress = (text: string): boolean => isIPv4(text) || isIPv6(text);

/** fe80::/10: on every interface by itself, never set or shown. */
export const isLinkLocal6 = (address: string): boolean => /^fe[89ab][0-9a-f]:/i.test(address);

export interface Cidr {
	type: 'INET' | 'INET6';
	address: string;
	netmask: number;
}

/** "192.168.1.5/24" to its parts, or the reason it is not one. */
export function parseCidr(text: string): Cidr | string {
	const t = text.trim();
	const m = /^([^/\s]+)\/(\d{1,3})$/.exec(t);
	if (!m) return `${t || 'An address'} must be written with its prefix length, like 192.168.1.5/24.`;
	const address = m[1]!;
	const bits = Number(m[2]);
	if (isIPv4(address)) {
		if (bits < 1 || bits > 32) return `${t}: the prefix length of an IPv4 address is 1 to 32.`;
		if (address === '0.0.0.0' || address.startsWith('127.') || Number(address.split('.')[0]) >= 224) return `${address} is not an address an interface can have.`;
		return { type: 'INET', address, netmask: bits };
	}
	if (isIPv6(address)) {
		if (bits < 1 || bits > 128) return `${t}: the prefix length of an IPv6 address is 1 to 128.`;
		if (isLinkLocal6(address)) return `${address} is a link-local address: every interface has one by itself.`;
		if (/^(::1?|ff)/i.test(address)) return `${address} is not an address an interface can have.`;
		return { type: 'INET6', address, netmask: bits };
	}
	return `${address} is not an IP address.`;
}

export const cidrText = (c: Cidr): string => `${c.address}/${c.netmask}`;

// ---- global settings ------------------------------------------------------------------------------------------------------

const LABEL = /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export function hostnameProblem(name: string): string | null {
	if (!name) return 'The host name can not be empty.';
	if (!LABEL.test(name)) return 'The host name is letters, digits and hyphens (no dots), 63 characters at most, and does not start or end with a hyphen.';
	return null;
}

export function domainProblem(domain: string): string | null {
	if (!domain) return 'The domain can not be empty.';
	if (domain.length > 253) return 'The domain is 253 characters at most.';
	if (!domain.split('.').every((l) => LABEL.test(l))) return 'The domain is names of letters, digits and hyphens joined with dots, like ad.example.com.';
	return null;
}

export const MAX_SEARCH_DOMAINS = 5;

export interface SettingsDraft {
	hostname: string;
	domain: string;
	gateway4: string;
	gateway6: string;
	nameservers: string[];
	searchDomains: string[];
}

export function draftOf(s: NetSettings | null): SettingsDraft {
	return { hostname: s?.hostname ?? '', domain: s?.domain ?? '', gateway4: s?.gateway4 ?? '', gateway6: s?.gateway6 ?? '', nameservers: [...(s?.nameservers ?? [])], searchDomains: [...(s?.searchDomains ?? [])] };
}

/** Cleans a draft the way it is sent: trimmed, no blanks, no repeats, names in lower case. */
export function normalizeDraft(d: SettingsDraft): SettingsDraft {
	const list = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];
	return {
		hostname: d.hostname.trim(),
		domain: d.domain.trim().toLowerCase(),
		gateway4: d.gateway4.trim(),
		gateway6: d.gateway6.trim(),
		nameservers: list(d.nameservers),
		searchDomains: list(d.searchDomains.map((x) => x.toLowerCase()))
	};
}

/** What is wrong with a draft, in the order the form shows it; empty when it can be sent. */
export function settingsProblems(raw: SettingsDraft): string[] {
	const d = normalizeDraft(raw);
	const out: string[] = [];
	const host = hostnameProblem(d.hostname);
	if (host) out.push(host);
	const domain = domainProblem(d.domain);
	if (domain) out.push(domain);
	if (d.gateway4 && !isIPv4(d.gateway4)) out.push(`${d.gateway4} is not an IPv4 address (the IPv4 gateway).`);
	if (d.gateway6 && !isIPv6(d.gateway6)) out.push(`${d.gateway6} is not an IPv6 address (the IPv6 gateway).`);
	if (d.nameservers.length > 3) out.push('TrueNAS keeps at most three name servers.');
	for (const n of d.nameservers) if (!isIpAddress(n)) out.push(`${n} is not an IP address (a name server).`);
	if (d.searchDomains.length > MAX_SEARCH_DOMAINS) out.push(`At most ${MAX_SEARCH_DOMAINS} search domains.`);
	for (const s of d.searchDomains) if (domainProblem(s)) out.push(`${s} is not a domain name (a search domain).`);
	return out;
}

/** The fields that differ, as the labels the dialog and the audit log use. */
export type SettingsField = 'host name' | 'domain' | 'IPv4 gateway' | 'IPv6 gateway' | 'name servers' | 'search domains';

export function settingsChanged(current: SettingsDraft, next: SettingsDraft): SettingsField[] {
	const a = normalizeDraft(current);
	const b = normalizeDraft(next);
	const out: SettingsField[] = [];
	if (a.hostname !== b.hostname) out.push('host name');
	if (a.domain !== b.domain) out.push('domain');
	if (a.gateway4 !== b.gateway4) out.push('IPv4 gateway');
	if (a.gateway6 !== b.gateway6) out.push('IPv6 gateway');
	if (a.nameservers.join(' ') !== b.nameservers.join(' ')) out.push('name servers');
	if (a.searchDomains.join(' ') !== b.searchDomains.join(' ')) out.push('search domains');
	return out;
}

/** The fields that need the host name typed: a wrong one can cut the server off or confuse what knows it by name. */
export const RISKY_SETTINGS: readonly SettingsField[] = ['host name', 'IPv4 gateway', 'IPv6 gateway'];

/** What `network.configuration.update` is sent: only the fields that differ, and nothing else (never the proxy, hosts file, announcements or activity). */
export function settingsPatch(current: SettingsDraft, next: SettingsDraft): Record<string, unknown> {
	const a = normalizeDraft(current);
	const b = normalizeDraft(next);
	const out: Record<string, unknown> = {};
	if (a.hostname !== b.hostname) out.hostname = b.hostname;
	if (a.domain !== b.domain) out.domain = b.domain;
	if (a.gateway4 !== b.gateway4) out.ipv4gateway = b.gateway4;
	if (a.gateway6 !== b.gateway6) out.ipv6gateway = b.gateway6;
	if (a.nameservers.join(' ') !== b.nameservers.join(' ')) {
		// the three slots are filled from the top, with no gap
		out.nameserver1 = b.nameservers[0] ?? '';
		out.nameserver2 = b.nameservers[1] ?? '';
		out.nameserver3 = b.nameservers[2] ?? '';
	}
	if (a.searchDomains.join(' ') !== b.searchDomains.join(' ')) out.domains = b.searchDomains;
	return out;
}

// ---- interfaces -----------------------------------------------------------------------------------------------------------

export type VirtualKind = 'vlan' | 'bridge' | 'lag';

/** TrueNAS names a new virtual interface by its kind and a number. */
export const NAME_PATTERN: Record<VirtualKind, RegExp> = { vlan: /^vlan\d{1,4}$/, bridge: /^br\d{1,4}$/, lag: /^bond\d{1,4}$/ };
export const NAME_EXAMPLE: Record<VirtualKind, string> = { vlan: 'vlan10', bridge: 'br0', lag: 'bond0' };

export const LAG_PROTOCOLS = ['LACP', 'FAILOVER', 'LOADBALANCE', 'ROUNDROBIN', 'NONE'] as const;
export type LagProtocol = (typeof LAG_PROTOCOLS)[number];
export const HASH_POLICIES = ['LAYER2', 'LAYER2+3', 'LAYER3+4'] as const;
export const LACPDU_RATES = ['SLOW', 'FAST'] as const;

/** What a form edits on one interface: the same shape whether it is new or existing. */
export interface InterfaceDraft {
	description: string;
	ipv4Dhcp: boolean;
	ipv6Auto: boolean;
	/** One "address/prefix" per entry. */
	aliases: string[];
	/** Empty = TrueNAS's default (1500). */
	mtu: string;
	// bridge
	bridgeMembers: string[];
	stp: boolean;
	learning: boolean;
	// bond
	lagProtocol: LagProtocol;
	lagPorts: string[];
	hashPolicy: (typeof HASH_POLICIES)[number] | '';
	lacpduRate: (typeof LACPDU_RATES)[number] | '';
	// vlan
	vlanParent: string;
	vlanTag: string;
	vlanPcp: string;
}

export const MTU_MIN = 68;
export const MTU_MAX = 9216;

export const emptyDraft = (): InterfaceDraft => ({
	description: '',
	ipv4Dhcp: false,
	ipv6Auto: false,
	aliases: [],
	mtu: '',
	bridgeMembers: [],
	stp: false,
	learning: true,
	lagProtocol: 'LACP',
	lagPorts: [],
	hashPolicy: 'LAYER2+3',
	lacpduRate: 'SLOW',
	vlanParent: '',
	vlanTag: '',
	vlanPcp: ''
});

/** The form's starting point for an existing interface. */
export function draftOfInterface(i: NetInterface): InterfaceDraft {
	return {
		...emptyDraft(),
		description: i.description,
		ipv4Dhcp: i.ipv4Dhcp,
		ipv6Auto: i.ipv6Auto,
		aliases: i.aliases.map(cidrText),
		mtu: i.configuredMtu === null ? '' : String(i.configuredMtu),
		bridgeMembers: i.kind === 'bridge' ? [...i.members] : [],
		stp: i.bridge?.stp ?? false,
		learning: i.bridge?.learning ?? true,
		lagProtocol: (i.lag?.protocol as LagProtocol | undefined) ?? 'LACP',
		lagPorts: i.kind === 'lag' ? [...i.members] : [],
		hashPolicy: (i.lag?.hashPolicy as InterfaceDraft['hashPolicy'] | null | undefined) ?? '',
		lacpduRate: (i.lag?.lacpduRate as InterfaceDraft['lacpduRate'] | null | undefined) ?? '',
		vlanParent: i.parent ?? '',
		vlanTag: i.vlan === null ? '' : String(i.vlan),
		vlanPcp: i.vlanPcp === null ? '' : String(i.vlanPcp)
	};
}

const text = (s: string): string => s.trim();

/** Problems with the parts every interface has (description, addresses, DHCP, MTU). */
export function commonProblems(d: InterfaceDraft): string[] {
	const out: string[] = [];
	if (d.description.length > 200 || /[\u0000-\u001f\u007f]/.test(d.description)) out.push('The description is plain text of up to 200 characters.');
	const seen = new Set<string>();
	let has4 = false;
	let has6 = false;
	for (const a of d.aliases) {
		const c = parseCidr(a);
		if (typeof c === 'string') {
			out.push(c);
			continue;
		}
		const key = `${c.address.toLowerCase()}`;
		if (seen.has(key)) out.push(`${c.address} is listed twice.`);
		seen.add(key);
		if (c.type === 'INET') has4 = true;
		else has6 = true;
	}
	if (d.ipv4Dhcp && has4) out.push('An interface gets its IPv4 address from DHCP or has fixed ones, not both: turn DHCP off or remove the IPv4 addresses.');
	if (d.ipv6Auto && has6) out.push('An interface gets its IPv6 address automatically or has fixed ones, not both: turn automatic IPv6 off or remove the IPv6 addresses.');
	if (text(d.mtu) !== '') {
		const n = Number(d.mtu);
		if (!Number.isInteger(n) || n < MTU_MIN || n > MTU_MAX) out.push(`The MTU is a whole number from ${MTU_MIN} to ${MTU_MAX}, or empty for the default.`);
	}
	return out;
}

export function vlanProblems(d: InterfaceDraft): string[] {
	const out: string[] = [];
	if (!d.vlanParent) out.push('Pick the interface the VLAN runs on.');
	const tag = Number(d.vlanTag);
	if (!/^\d+$/.test(text(d.vlanTag)) || tag < 1 || tag > 4094) out.push('The VLAN tag is a whole number from 1 to 4094.');
	if (text(d.vlanPcp) !== '' && (!/^\d$/.test(text(d.vlanPcp)) || Number(d.vlanPcp) > 7)) out.push('The VLAN priority is 0 to 7, or empty.');
	return out;
}

export function bridgeProblems(d: InterfaceDraft): string[] {
	return d.bridgeMembers.length === 0 ? ['Pick at least one interface for the bridge.'] : [];
}

export function lagProblems(d: InterfaceDraft): string[] {
	const out: string[] = [];
	if (d.lagPorts.length === 0) out.push('Pick at least one port for the bond.');
	if (d.lagProtocol === 'LACP' && d.lagPorts.length < 2) out.push('LACP needs at least two ports.');
	if ((d.lagProtocol === 'LACP' || d.lagProtocol === 'LOADBALANCE') && !d.hashPolicy) out.push('Pick how traffic is spread over the ports (the hash policy).');
	if (d.lagProtocol === 'LACP' && !d.lacpduRate) out.push('Pick the LACP rate.');
	return out;
}

export function draftProblems(kind: VirtualKind | 'physical', d: InterfaceDraft, name?: string): string[] {
	const out: string[] = [];
	if (name !== undefined && kind !== 'physical' && !NAME_PATTERN[kind].test(name)) out.push(`The name is ${kind === 'vlan' ? 'vlan' : kind === 'bridge' ? 'br' : 'bond'} and a number, like ${NAME_EXAMPLE[kind]}.`);
	if (kind === 'vlan') out.push(...vlanProblems(d));
	if (kind === 'bridge') out.push(...bridgeProblems(d));
	if (kind === 'lag') out.push(...lagProblems(d));
	out.push(...commonProblems(d));
	return out;
}

/** Whether an interface is a port of a bond or a member of a bridge, and so can't have addresses of its own. */
export function memberOf(all: readonly NetInterface[], name: string): NetInterface | null {
	return all.find((i) => (i.kind === 'bridge' || i.kind === 'lag') && i.members.includes(name)) ?? null;
}

/** Interfaces that something else is built on (a VLAN's parent, a bridge member, a bond port): removing or reshaping them breaks that other interface. */
export function dependents(all: readonly NetInterface[], name: string): NetInterface[] {
	return all.filter((i) => i.name !== name && (i.parent === name || ((i.kind === 'bridge' || i.kind === 'lag') && i.members.includes(name))));
}

// ---- static routes ---------------------------------------------------------------------------------------------------------

export interface RouteDraft {
	destination: string;
	gateway: string;
	description: string;
}

/** A destination is a network ("10.5.0.0/16") or a single host ("10.5.0.9"), in the same family as the gateway; never the default route. */
export function routeProblems(d: RouteDraft): string[] {
	const out: string[] = [];
	const dest = d.destination.trim();
	const gw = d.gateway.trim();
	let family: 4 | 6 | null = null;
	if (!dest) out.push('Give the destination network, like 10.5.0.0/16.');
	else {
		const [addr, prefix, ...rest] = dest.split('/');
		const v4 = isIPv4(addr ?? '');
		const v6 = isIPv6(addr ?? '');
		if (rest.length || (!v4 && !v6)) out.push(`${dest} is not a network or an address.`);
		else {
			family = v4 ? 4 : 6;
			if (prefix !== undefined) {
				const n = Number(prefix);
				if (!/^\d{1,3}$/.test(prefix) || n > (v4 ? 32 : 128)) out.push(`${dest}: the prefix length is 0 to ${v4 ? 32 : 128}.`);
			}
			if (addr === '0.0.0.0' || addr === '::' || prefix === '0') out.push('A route to everywhere is the default gateway: set it in the settings above, not here.');
			if (v6 && isLinkLocal6(addr!)) out.push('A link-local destination is not routed.');
		}
	}
	if (!gw) out.push('Give the gateway address.');
	else if (!isIpAddress(gw)) out.push(`${gw} is not an IP address (the gateway).`);
	else if (family !== null && (family === 4) !== isIPv4(gw)) out.push('The destination and the gateway must both be IPv4 or both IPv6.');
	if (d.description.length > 200 || /[\u0000-\u001f\u007f]/.test(d.description)) out.push('The description is plain text of up to 200 characters.');
	return out;
}

export const routeDraftOf = (r: StaticRoute): RouteDraft => ({ destination: r.destination, gateway: r.gateway, description: r.description });

// ---- reachability -----------------------------------------------------------------------------------------------------------

const v4num = (a: string): number => a.split('.').reduce((n, p) => n * 256 + Number(p), 0);

/** Whether an IPv4 address lies inside "address/prefix". */
export function inSubnet4(address: string, net: Cidr): boolean {
	if (net.type !== 'INET' || !isIPv4(address)) return false;
	const mask = net.netmask === 0 ? 0 : (0xffffffff << (32 - net.netmask)) >>> 0;
	return ((v4num(address) & mask) >>> 0) === ((v4num(net.address) & mask) >>> 0);
}

/**
 * An IPv4 gateway has to be reachable on a network one of the interfaces is on, or TrueNAS can't use it. Returns null when it is (or when it can't be
 * told: an interface that takes its address from DHCP has addresses this list does not hold).
 */
export function gatewayProblem(gateway: string, interfaces: readonly NetInterface[]): string | null {
	if (!gateway || !isIPv4(gateway)) return null;
	if (interfaces.some((i) => i.ipv4Dhcp)) return null;
	if (interfaces.some((i) => i.aliases.some((a) => inSubnet4(gateway, a)))) return null;
	return `${gateway} is not on any network this server has an address on, so it could not be reached.`;
}

// ---- interface changes ------------------------------------------------------------------------------------------------------

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
const aliasKey = (a: string): string => {
	const c = parseCidr(a);
	return typeof c === 'string' ? a : `${c.address.toLowerCase()}/${c.netmask}`;
};
const toParam = (c: Cidr) => ({ type: c.type, address: c.address, netmask: c.netmask });

export type IfaceFieldName = 'description' | 'addresses' | 'DHCP' | 'automatic IPv6' | 'MTU' | 'bridge members' | 'spanning tree' | 'learning' | 'bond protocol' | 'bond ports' | 'hash policy' | 'LACP rate' | 'VLAN interface' | 'VLAN tag' | 'VLAN priority';

/** What differs between an interface and the form, by name. For a new interface everything that is set counts. */
export function interfaceChanged(kind: VirtualKind | 'physical', current: InterfaceDraft, next: InterfaceDraft): IfaceFieldName[] {
	const out: IfaceFieldName[] = [];
	if (current.description.trim() !== next.description.trim()) out.push('description');
	if (!sameList(current.aliases.map(aliasKey), next.aliases.map(aliasKey))) out.push('addresses');
	if (current.ipv4Dhcp !== next.ipv4Dhcp) out.push('DHCP');
	if (current.ipv6Auto !== next.ipv6Auto) out.push('automatic IPv6');
	if (current.mtu.trim() !== next.mtu.trim()) out.push('MTU');
	if (kind === 'bridge') {
		if (!sameList(current.bridgeMembers, next.bridgeMembers)) out.push('bridge members');
		if (current.stp !== next.stp) out.push('spanning tree');
		if (current.learning !== next.learning) out.push('learning');
	}
	if (kind === 'lag') {
		if (current.lagProtocol !== next.lagProtocol) out.push('bond protocol');
		if (!sameList(current.lagPorts, next.lagPorts)) out.push('bond ports');
		if (current.hashPolicy !== next.hashPolicy) out.push('hash policy');
		if (current.lacpduRate !== next.lacpduRate) out.push('LACP rate');
	}
	if (kind === 'vlan') {
		if (current.vlanParent !== next.vlanParent) out.push('VLAN interface');
		if (current.vlanTag.trim() !== next.vlanTag.trim()) out.push('VLAN tag');
		if (current.vlanPcp.trim() !== next.vlanPcp.trim()) out.push('VLAN priority');
	}
	return out;
}

const KIND_TYPE = { vlan: 'VLAN', bridge: 'BRIDGE', lag: 'LINK_AGGREGATION' } as const;

/**
 * The call's data: only the fields that differ on an update, every field the kind has on a create. Nothing outside the form's own fields:
 * never failover settings, `fec_mode` or the name of an interface that exists.
 */
export function interfaceParam(kind: VirtualKind | 'physical', current: InterfaceDraft | null, next: InterfaceDraft, name?: string): InterfaceParam {
	const base = current ?? emptyDraft();
	const changed = new Set(current ? interfaceChanged(kind, current, next) : interfaceChanged(kind, emptyDraft(), next));
	const creating = current === null;
	const out: InterfaceParam = {};
	if (creating && kind !== 'physical') {
		out.type = KIND_TYPE[kind];
		if (name) out.name = name;
	}
	if (changed.has('description') || (creating && next.description.trim())) out.description = next.description.trim();
	if (changed.has('DHCP') || (creating && next.ipv4Dhcp)) out.ipv4_dhcp = next.ipv4Dhcp;
	if (changed.has('automatic IPv6') || (creating && next.ipv6Auto)) out.ipv6_auto = next.ipv6Auto;
	if (changed.has('addresses') || (creating && next.aliases.length)) {
		out.aliases = next.aliases.map(parseCidr).filter((c): c is Cidr => typeof c !== 'string').map(toParam);
	}
	if (changed.has('MTU')) out.mtu = next.mtu.trim() === '' ? null : Number(next.mtu);
	if (kind === 'bridge') {
		if (creating || changed.has('bridge members')) out.bridge_members = [...next.bridgeMembers];
		if (changed.has('spanning tree') || (creating && next.stp)) out.stp = next.stp;
		if (changed.has('learning') || (creating && !next.learning)) out.enable_learning = next.learning;
	}
	if (kind === 'lag') {
		if (creating || changed.has('bond protocol')) out.lag_protocol = next.lagProtocol;
		if (creating || changed.has('bond ports')) out.lag_ports = [...next.lagPorts];
		const needsHash = next.lagProtocol === 'LACP' || next.lagProtocol === 'LOADBALANCE';
		if (changed.has('hash policy') || (creating && needsHash)) out.xmit_hash_policy = next.hashPolicy === '' ? null : next.hashPolicy;
		if (changed.has('LACP rate') || (creating && next.lagProtocol === 'LACP')) out.lacpdu_rate = next.lacpduRate === '' ? null : next.lacpduRate;
	}
	if (kind === 'vlan') {
		if (creating || changed.has('VLAN interface')) out.vlan_parent_interface = next.vlanParent;
		if (creating || changed.has('VLAN tag')) out.vlan_tag = Number(next.vlanTag);
		if (changed.has('VLAN priority') || (creating && next.vlanPcp.trim() !== '')) out.vlan_pcp = next.vlanPcp.trim() === '' ? null : Number(next.vlanPcp);
	}
	void base;
	return out;
}

/** Addresses the change takes away from the interface (as "address/prefix"). */
export function removedAddresses(current: InterfaceDraft, next: InterfaceDraft): string[] {
	const keep = new Set(next.aliases.map(aliasKey));
	return current.aliases.filter((a) => !keep.has(aliasKey(a)));
}

/** Whether a host written as an IP address (what Remora connects to) is one of these addresses. */
export function hostIsAmong(host: string, addresses: readonly string[]): boolean {
	const h = host.trim().replace(/^\[|\]$/g, '').toLowerCase();
	return addresses.some((a) => {
		const c = parseCidr(a);
		return typeof c !== 'string' && c.address.toLowerCase() === h;
	});
}

/** Plain names of the interface kinds as the page shows them. */
export const kindOfInterface = (i: NetInterface): VirtualKind | 'physical' | 'other' => (i.kind === 'lag' ? 'lag' : i.kind === 'vlan' ? 'vlan' : i.kind === 'bridge' ? 'bridge' : i.kind === 'physical' ? 'physical' : 'other');

/** The next free name of a new VLAN, bridge or bond, as TrueNAS names them (vlan5 is taken: vlan6 is not offered; the first free number from 0, or the VLAN's tag for a VLAN). */
export function nextName(kind: VirtualKind, taken: readonly string[], tag?: number): string {
	const prefix = kind === 'vlan' ? 'vlan' : kind === 'bridge' ? 'br' : 'bond';
	if (kind === 'vlan' && tag && !taken.includes(`vlan${tag}`)) return `vlan${tag}`;
	for (let n = kind === 'vlan' ? 1 : 0; n < 10000; n++) if (!taken.includes(`${prefix}${n}`)) return `${prefix}${n}`;
	return `${prefix}0`;
}

/** A host Remora connects to: a name or an IP address, with an optional port. */
export function hostProblem(host: string): string | null {
	const h = host.trim();
	if (!h) return 'Type the address or name Remora should use for this server.';
	const v6 = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(h);
	const bare = v6 ? v6[1]! : isIPv6(h) ? h : h.replace(/:(\d{1,5})$/, '');
	if (isIpAddress(bare)) return null;
	return /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(bare) ? null : `${h} is not an address or a name.`;
}
