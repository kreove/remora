/**
 * Changing a server's network interfaces: addresses and DHCP of a port, and making, changing and deleting VLANs, bonds and bridges
 * (`POST /api/network {action: iface-update | iface-create | iface-delete}`). User's OK 2026-12-16, with the safety net they chose: apply, then confirm.
 *
 * TrueNAS keeps interface changes **staged** (`interface.create|update|delete`) until `interface.commit`. Remora stages exactly one change, asks TrueNAS what
 * it would wipe from the network settings, commits with `{rollback: true, checkin_timeout}` and then proves it can still reach the server, from its new address
 * when the change moved it (the host saved on the Servers page is changed first and put back if anything fails), reads the interface back, and only then
 * sends `interface.checkin`. Without the check-in TrueNAS undoes the change by itself when the time is up, so a wrong address or gateway costs about a
 * minute and a half, not a trip to the console. Remora never sends `interface.checkin` unless it saw the change work.
 *
 * Never sent: failover settings, `fec_mode`, `interface.cancel_rollback`, a rename of an interface, or anything for an interface kind Remora doesn't list
 * (physical ports are changed, never created or deleted). One change per request; a request is refused while TrueNAS already holds staged changes.
 */
import type { InterfaceParam } from '../api/extra.ts';
import { hostName } from '../cert-switch.ts';
import {
	draftProblems,
	hostIsAmong,
	hostProblem,
	interfaceChanged,
	interfaceParam,
	isIpAddress,
	kindOfInterface,
	memberOf,
	dependents,
	NAME_PATTERN,
	parseCidr,
	removedAddresses,
	draftOfInterface,
	cidrText,
	type InterfaceDraft,
	type VirtualKind
} from '../net-edit.ts';
import type { NetInterface } from '../network.ts';
import { asObject } from './dataset-writes.ts';
import { InputError } from './shares.ts';
import { CallTimeoutError, ConnectionClosedError, TrueNASError } from './truenas/connection.ts';
import type { Actor, Writer } from './writer.ts';

export interface IfaceCommon {
	/** The person ticked that this change can cut the server off (TrueNAS undoes it unless Remora confirms). */
	acceptRisk: boolean;
	/** The address or name Remora should connect to from now on, when the change moves the one it uses ('' = unchanged). */
	newHost: string;
}

export type IfaceInput =
	| ({ action: 'iface-update'; name: string; draft: InterfaceDraft } & IfaceCommon)
	| ({ action: 'iface-create'; kind: VirtualKind; name: string; draft: InterfaceDraft } & IfaceCommon)
	| ({ action: 'iface-delete'; name: string; confirm: string } & IfaceCommon);

const DRAFT_KEYS = ['description', 'ipv4Dhcp', 'ipv6Auto', 'aliases', 'mtu', 'bridgeMembers', 'stp', 'learning', 'lagProtocol', 'lagPorts', 'hashPolicy', 'lacpduRate', 'vlanParent', 'vlanTag', 'vlanPcp'];

const str = (v: unknown, what: string): string => {
	if (typeof v !== 'string') throw new InputError(`${what} must be text.`);
	return v;
};
const bool = (v: unknown, what: string): boolean => {
	if (typeof v !== 'boolean') throw new InputError(`${what} must be true or false.`);
	return v;
};
const strings = (v: unknown, what: string): string[] => {
	if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new InputError(`${what} must be a list of text.`);
	return (v as string[]).map((x) => x.trim());
};

export function parseDraft(raw: unknown): InterfaceDraft {
	const o = asObject(raw, DRAFT_KEYS);
	const lagProtocol = str(o.lagProtocol ?? 'LACP', 'The bond protocol');
	if (!['LACP', 'FAILOVER', 'LOADBALANCE', 'ROUNDROBIN', 'NONE'].includes(lagProtocol)) throw new InputError('Unknown bond protocol.');
	const hashPolicy = str(o.hashPolicy ?? '', 'The hash policy');
	if (!['', 'LAYER2', 'LAYER2+3', 'LAYER3+4'].includes(hashPolicy)) throw new InputError('Unknown hash policy.');
	const lacpduRate = str(o.lacpduRate ?? '', 'The LACP rate');
	if (!['', 'SLOW', 'FAST'].includes(lacpduRate)) throw new InputError('Unknown LACP rate.');
	return {
		description: str(o.description ?? '', 'The description').trim(),
		ipv4Dhcp: bool(o.ipv4Dhcp ?? false, 'DHCP'),
		ipv6Auto: bool(o.ipv6Auto ?? false, 'Automatic IPv6'),
		aliases: strings(o.aliases ?? [], 'The addresses'),
		mtu: str(o.mtu ?? '', 'The MTU').trim(),
		bridgeMembers: strings(o.bridgeMembers ?? [], 'The bridge members'),
		stp: bool(o.stp ?? false, 'Spanning tree'),
		learning: bool(o.learning ?? true, 'Learning'),
		lagProtocol: lagProtocol as InterfaceDraft['lagProtocol'],
		lagPorts: strings(o.lagPorts ?? [], 'The bond ports'),
		hashPolicy: hashPolicy as InterfaceDraft['hashPolicy'],
		lacpduRate: lacpduRate as InterfaceDraft['lacpduRate'],
		vlanParent: str(o.vlanParent ?? '', 'The VLAN interface').trim(),
		vlanTag: str(o.vlanTag ?? '', 'The VLAN tag').trim(),
		vlanPcp: str(o.vlanPcp ?? '', 'The VLAN priority').trim()
	};
}

const IFACE_NAME = /^[a-z][a-z0-9]{0,14}$/i;
const ifaceName = (v: unknown): string => {
	const n = str(v, 'The interface name').trim();
	if (!IFACE_NAME.test(n)) throw new InputError('Pick an interface.');
	return n;
};

export function parseIfaceInput(raw: unknown): IfaceInput {
	const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
	if (!o) throw new InputError('Expected a JSON object.');
	const common = (b: Record<string, unknown>): IfaceCommon => ({ acceptRisk: b.acceptRisk === undefined ? false : bool(b.acceptRisk, 'acceptRisk'), newHost: b.newHost === undefined ? '' : str(b.newHost, 'The new address').trim() });
	switch (o.action) {
		case 'iface-update': {
			const b = asObject(o, ['action', 'name', 'draft', 'acceptRisk', 'newHost']);
			return { action: 'iface-update', name: ifaceName(b.name), draft: parseDraft(b.draft), ...common(b) };
		}
		case 'iface-create': {
			const b = asObject(o, ['action', 'kind', 'name', 'draft', 'acceptRisk', 'newHost']);
			if (b.kind !== 'vlan' && b.kind !== 'bridge' && b.kind !== 'lag') throw new InputError('Pick what to make: a VLAN, a bridge or a bond.');
			return { action: 'iface-create', kind: b.kind, name: ifaceName(b.name), draft: parseDraft(b.draft), ...common(b) };
		}
		case 'iface-delete': {
			const b = asObject(o, ['action', 'name', 'confirm', 'acceptRisk', 'newHost']);
			return { action: 'iface-delete', name: ifaceName(b.name), confirm: str(b.confirm ?? '', 'confirm').trim(), ...common(b) };
		}
		default:
			throw new InputError('Unknown interface action.');
	}
}

/** What the checks need, read fresh. */
export interface IfaceState {
	interfaces: NetInterface[];
	/** Parts of the network read that failed (the page's `problems`). */
	problems: string[];
	/** Every address the box has now, lower case, bare. */
	inUse: string[];
	/** `interface.has_pending_changes`; null when it could not be read. */
	pending: boolean | null;
	/** The host Remora connects to now ("" when not known); and whether it can be changed (the server is on the Servers page). */
	host: string;
	canSetHost: boolean;
}

const bare = (cidrOrAddress: string): string => cidrOrAddress.split('/')[0]!.toLowerCase();
const isMember = (all: readonly NetInterface[], name: string): boolean => memberOf(all, name) !== null;

/** Checks every part of the draft against the other interfaces. Returns the first problem. */
function relationProblems(kind: VirtualKind | 'physical', name: string, draft: InterfaceDraft, all: readonly NetInterface[], isNew: boolean): string | null {
	const others = all.filter((i) => i.name !== name);
	const has = (n: string) => others.find((i) => i.name === n);
	const usable = (n: string, what: string): string | null => {
		const i = has(n);
		if (!i) return `${n} is not an interface of this server.`;
		const owner = memberOf(all, n);
		if (owner && owner.name !== name) return `${n} is already part of ${owner.name}.`;
		if (i.aliases.length || i.ipv4Dhcp || i.ipv6Auto || i.addresses.length) return `${n} has addresses of its own: a ${what} can only use an interface without addresses. Move the addresses to the ${what} in a second step.`;
		return null;
	};
	if (kind === 'vlan') {
		const parent = has(draft.vlanParent);
		if (!parent) return `${draft.vlanParent || 'The VLAN interface'} is not an interface of this server.`;
		if (parent.kind === 'vlan') return 'A VLAN can not run on another VLAN.';
		const owner = memberOf(all, parent.name);
		if (owner) return `${parent.name} is part of ${owner.name}: run the VLAN on ${owner.name}.`;
		const tag = Number(draft.vlanTag);
		const twin = others.find((i) => i.kind === 'vlan' && i.parent === draft.vlanParent && i.vlan === tag);
		if (twin) return `${twin.name} is already VLAN ${tag} on ${draft.vlanParent}.`;
	}
	if (kind === 'bridge') for (const m of draft.bridgeMembers) {
		if (has(m)?.kind === 'bridge') return `${m} is a bridge: a bridge can not hold a bridge.`;
		const p = usable(m, 'bridge');
		if (p) return p;
	}
	if (kind === 'lag') for (const m of draft.lagPorts) {
		const i = has(m);
		if (i && i.kind !== 'physical') return `${m} is not a physical port: a bond uses ports.`;
		const p = usable(m, 'bond');
		if (p) return p;
	}
	// a member can't have addresses of its own
	if (!isNew && (draft.aliases.length || draft.ipv4Dhcp || draft.ipv6Auto)) {
		const owner = memberOf(all, name);
		if (owner) return `${name} is part of ${owner.name}, which holds the addresses: it can not have addresses of its own.`;
	}
	return null;
}

/** The ticks and the typed name a change needs, or a reason it can't be made (null: it can). */
export function ifaceBlocked(input: IfaceInput, state: IfaceState): string | null {
	if (state.problems.some((p) => p.startsWith('Interfaces'))) return 'The interfaces could not be read, so nothing is changed.';
	if (state.pending === null) return 'Could not ask TrueNAS whether network changes are already waiting, so nothing is changed.';
	if (state.pending) return 'TrueNAS already holds network changes that were staged but not applied (in its own interface or another tool). Apply or discard them there first.';
	const all = state.interfaces;
	const current = all.find((i) => i.name === input.name) ?? null;
	const host = state.host;
	const tick = (reason: string): string | null => (input.acceptRisk ? null : `Tick the box: ${reason}`);

	const hostAmong = (addresses: readonly string[]) => host !== '' && hostIsAmong(hostName(host), addresses);
	const movedHost = (lost: readonly string[], keep: readonly string[]): string | null => {
		if (!hostAmong(lost)) {
			if (input.newHost) return 'The new address is only for a change that takes away the address Remora uses for this server.';
			return null;
		}
		if (!state.canSetHost) return `This change takes away ${host}, the address Remora is deployed with, and Remora can not change that one (it is not on the Servers page). Add the server on the Servers page first, or change it from TrueNAS.`;
		if (!input.newHost) return `This change takes away ${host}, the address Remora uses to reach this server. Type the address Remora should use afterwards.`;
		const p = hostProblem(input.newHost);
		if (p) return p;
		const wanted = hostName(input.newHost);
		// an address has to be one the interface will have; a name can't be checked
		if (isIpAddress(wanted) && !hostIsAmong(wanted, keep)) return `${input.newHost} is not an address this interface will have.`;
		return null;
	};

	if (input.action === 'iface-delete') {
		if (!current) return `${input.name} is not an interface of this server.`;
		const kind = kindOfInterface(current);
		if (kind !== 'vlan' && kind !== 'bridge' && kind !== 'lag') return 'Only a VLAN, a bridge or a bond can be deleted here, never a physical port.';
		const deps = dependents(all, current.name);
		if (deps.length) return `${deps.map((d) => d.name).join(', ')} ${deps.length === 1 ? 'runs' : 'run'} on ${current.name}: delete or change ${deps.length === 1 ? 'it' : 'them'} first.`;
		if (input.confirm !== current.name) return `Type the interface name, ${current.name}, to confirm.`;
		return tick('deleting an interface can cut this server off. TrueNAS undoes it after about 90 seconds unless Remora can still reach it.') ?? movedHost(current.aliases.map(cidrText), []);
	}

	const kind = input.action === 'iface-create' ? input.kind : current ? kindOfInterface(current) : null;
	if (input.action === 'iface-update') {
		if (!current) return `${input.name} is not an interface of this server.`;
		if (kind === 'other' || kind === null) return `${input.name} is a kind of interface Remora does not change.`;
	} else {
		if (current) return `There is already an interface called ${input.name}.`;
		if (!NAME_PATTERN[input.kind].test(input.name)) return draftProblems(input.kind, input.draft, input.name)[0] ?? 'That name is not allowed.';
	}
	const draft = input.draft;
	const problems = draftProblems(kind as VirtualKind | 'physical', draft, input.action === 'iface-create' ? input.name : undefined);
	if (problems.length) return problems[0]!;
	const rel = relationProblems(kind as VirtualKind | 'physical', input.name, draft, all, input.action === 'iface-create');
	if (rel) return rel;

	// new addresses must not be in use anywhere on the box
	const had = new Set((current?.aliases ?? []).map((a) => bare(cidrText(a))));
	for (const a of draft.aliases) {
		const c = parseCidr(a);
		if (typeof c === 'string') continue;
		if (!had.has(c.address.toLowerCase()) && state.inUse.includes(c.address.toLowerCase())) return `${c.address} is already an address of this server.`;
	}

	if (input.action === 'iface-create') {
		if (input.newHost) return 'A new interface does not move the address Remora uses.';
		return tick('a new interface can change how this server is reached. TrueNAS undoes it after about 90 seconds unless Remora can still reach it.');
	}
	const before = draftOfInterface(current!);
	const changed = interfaceChanged(kind as VirtualKind | 'physical', before, draft);
	if (!changed.length) return 'Nothing to change.';
	if (changed.length === 1 && changed[0] === 'description') {
		if (input.newHost) return 'A new description does not move the address Remora uses.';
		return null;
	}
	const lost = removedAddresses(before, draft);
	const dhcpOn = draft.ipv4Dhcp && !before.ipv4Dhcp;
	const moved = movedHost(dhcpOn ? before.aliases : lost, draft.aliases);
	return tick('this change can cut the server off. TrueNAS undoes it after about 90 seconds unless Remora can still reach it.') ?? moved;
}

/** The staged call, its audit text and what to see afterwards. */
export interface IfacePlan {
	stage: { method: 'interface.create'; params: [InterfaceParam] } | { method: 'interface.update'; params: [string, InterfaceParam] } | { method: 'interface.delete'; params: [string] };
	/** For the audit log: names the interface and the fields. */
	target: string;
	/** Null when the interfaces read back show the change; otherwise what is still wrong. */
	expect: (interfaces: readonly NetInterface[]) => string | null;
	newHost: string;
}

const cut = (s: string, n = 400): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

export function planIface(input: IfaceInput, interfaces: readonly NetInterface[], server: string): IfacePlan {
	if (input.action === 'iface-delete') {
		return {
			stage: { method: 'interface.delete', params: [input.name] },
			target: cut(`delete interface ${input.name} on ${server}`),
			expect: (now) => (now.some((i) => i.name === input.name) ? `${input.name} is still there.` : null),
			newHost: input.newHost
		};
	}
	const draft = input.draft;
	const addrs = draft.aliases.map((a) => parseCidr(a)).filter((c) => typeof c !== 'string').map((c) => cidrText(c as never).toLowerCase());
	const expect = (now: readonly NetInterface[]): string | null => {
		const i = now.find((x) => x.name === input.name);
		if (!i) return `${input.name} is not there.`;
		if (!sameSet(i.aliases.map((a) => cidrText(a).toLowerCase()), addrs)) return `${input.name} does not have the addresses that were set.`;
		if (i.ipv4Dhcp !== draft.ipv4Dhcp) return `${input.name} does not have the DHCP setting that was set.`;
		return null;
	};
	if (input.action === 'iface-create') {
		const kind = input.kind;
		const what = kind === 'vlan' ? `VLAN ${draft.vlanTag} on ${draft.vlanParent}` : kind === 'bridge' ? `bridge of ${draft.bridgeMembers.join('+')}` : `bond (${draft.lagProtocol}) of ${draft.lagPorts.join('+')}`;
		return { stage: { method: 'interface.create', params: [interfaceParam(kind, null, draft, input.name)] }, target: cut(`create ${what} as ${input.name} on ${server}${addrs.length ? `, addresses ${addrs.join(', ')}` : ''}${draft.ipv4Dhcp ? ', DHCP' : ''}`), expect, newHost: '' };
	}
	const current = interfaces.find((i) => i.name === input.name)!;
	const kind = kindOfInterface(current) as VirtualKind | 'physical';
	const before = draftOfInterface(current);
	const fields = interfaceChanged(kind, before, draft);
	const param = interfaceParam(kind, before, draft);
	const detail = fields.map((f) => (f === 'addresses' ? `addresses ${addrs.join(', ') || 'none'}` : f === 'DHCP' ? `DHCP ${draft.ipv4Dhcp ? 'on' : 'off'}` : f)).join('; ');
	return { stage: { method: 'interface.update', params: [input.name, param] }, target: cut(`change interface ${input.name} on ${server}: ${detail}`), expect, newHost: input.newHost };
}

export interface IfaceEnv {
	/** `interface.has_pending_changes` on the write connection. */
	hasPending(): Promise<boolean>;
	/** `interface.network_config_to_be_removed`: gateway and name server fields TrueNAS would wipe when the change is applied. */
	toBeRemoved(): Promise<string[]>;
	/** The host Remora connects to now. */
	currentHost: string;
	/** Saves the host for the server (this reconnects it). */
	setHost(host: string): Promise<void>;
	/** The server's writer once it is connected again, or throws when it is not within the time. */
	writerReady(timeoutMs: number): Promise<Writer>;
	/** The interfaces read fresh (through the connection that is current now). */
	readInterfaces(): Promise<NetInterface[]>;
	sleep(ms: number): Promise<void>;
	now(): number;
}

export interface IfaceTiming {
	/** `checkin_timeout` of the commit: TrueNAS undoes the change this long after it unless it is confirmed. */
	checkinSeconds: number;
	/** How long to wait for Remora's own write connection. */
	reconnectMs: number;
	/** How long to wait for the interfaces to read back right. */
	verifyMs: number;
	pollMs: number;
}

export const CHECKIN_SECONDS = 90;
export const IFACE_TIMING: IfaceTiming = { checkinSeconds: CHECKIN_SECONDS, reconnectMs: 50_000, verifyMs: 25_000, pollMs: 2500 };

/** A call that failed because the connection went away, not because TrueNAS said no: the change may well have been applied. */
const transportError = (err: unknown): boolean => err instanceof ConnectionClosedError || err instanceof CallTimeoutError;

/**
 * Stages, applies with a roll-back timer and confirms. Throws with a message that says what state the server is in: TrueNAS keeps the change only after the
 * check-in, so every failure after the commit ends with TrueNAS going back by itself about `checkinSeconds` after the commit.
 */
export async function runIfaceChange(writer: Writer, actor: Actor, plan: IfacePlan, env: IfaceEnv, timing: IfaceTiming = IFACE_TIMING): Promise<void> {
	if (await env.hasPending()) throw new InputError('TrueNAS already holds network changes that were staged but not applied. Apply or discard them there first.');
	const discard = async (): Promise<void> => {
		try {
			if (await env.hasPending()) await writer.run(actor, 'interface.rollback', [], `discard the staged change to ${plan.target.split(' on ')[0]}`);
		} catch {
			// nothing more can be done from here; the message says it
		}
	};
	// 1. stage
	try {
		const s = plan.stage;
		if (s.method === 'interface.create') await writer.run(actor, 'interface.create', s.params, plan.target);
		else if (s.method === 'interface.update') await writer.run(actor, 'interface.update', s.params, plan.target);
		else await writer.run(actor, 'interface.delete', s.params, plan.target);
	} catch (err) {
		await discard();
		throw err;
	}
	// 2. what would the change wipe from the network settings?
	let wiped: string[];
	try {
		wiped = await env.toBeRemoved();
	} catch (err) {
		await discard();
		throw new Error(`Could not ask TrueNAS what the change would remove from the network settings, so it was not applied (${(err as Error).message}). Nothing is changed.`);
	}
	if (wiped.length) {
		await discard();
		throw new InputError(`Applying this change would clear ${wiped.join(', ')} from the network settings (TrueNAS does that when no interface is left on the gateway's or name server's network). It was not applied: nothing is changed.`);
	}
	// 3. apply with the roll-back timer
	const undoAt = `TrueNAS undoes the change by itself about ${timing.checkinSeconds} seconds after it was applied unless it is confirmed.`;
	const where = plan.target.split(' on ')[0]!;
	try {
		await writer.run(actor, 'interface.commit', [{ rollback: true, checkin_timeout: timing.checkinSeconds }], `apply the network change (${where}); ${undoAt}`);
	} catch (err) {
		if (err instanceof TrueNASError) {
			await discard();
			throw new Error(`TrueNAS did not apply the change: ${(err as TrueNASError).reason ?? (err as Error).message}. TrueNAS went back to how it was.`);
		}
		if (!transportError(err)) throw err;
		// the connection dropped while applying: it may have worked, so see whether Remora can reach the server
	}
	// 4. follow the server to its new address
	const oldHost = env.currentHost;
	let hostChanged = false;
	const putBack = async (): Promise<string> => {
		if (!hostChanged) return '';
		try {
			await env.setHost(oldHost);
			return ' Remora went back to the old address for this server.';
		} catch {
			return " Remora could not put the old address back: check this server's address on the Servers page.";
		}
	};
	if (plan.newHost && plan.newHost !== oldHost) {
		try {
			await env.setHost(plan.newHost);
			hostChanged = true;
		} catch (err) {
			throw new Error(`Remora could not save the new address (${(err as Error).message}). The change was not confirmed. ${undoAt}`);
		}
	}
	// 5. can Remora still reach the server?
	let ready: Writer;
	try {
		ready = await env.writerReady(timing.reconnectMs);
	} catch (err) {
		const back = await putBack();
		throw new Error(`Remora could not reach the server after the change (${(err as Error).message}). It was not confirmed. ${undoAt}${back}`);
	}
	// 6. does it read back right?
	const started = env.now();
	let problem: string | null = 'not read yet';
	while (env.now() - started < timing.verifyMs) {
		try {
			problem = plan.expect(await env.readInterfaces());
			if (problem === null) break;
		} catch (err) {
			problem = `the interfaces could not be read (${(err as Error).message})`;
		}
		await env.sleep(timing.pollMs);
	}
	if (problem !== null) {
		const back = await putBack();
		throw new Error(`The change did not read back right (${problem}). It was not confirmed. ${undoAt}${back}`);
	}
	// 7. confirm, so TrueNAS keeps it
	try {
		await ready.run(actor, 'interface.checkin', [], `confirm the network change (${where})`);
	} catch (err) {
		const back = await putBack();
		throw new Error(`TrueNAS did not take the confirmation (${(err as Error).message}). ${undoAt}${back}`);
	}
}
