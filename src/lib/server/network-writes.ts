/**
 * Changing a server's network settings that apply at once: the host name, domain, name servers, search domains and gateways
 * (`network.configuration.update`) and static routes (`staticroute.create|update|delete`). User's OK 2026-12-16. Interface changes (addresses,
 * DHCP, VLANs, bonds, bridges) are staged and confirmed, which is `interface-writes.ts`.
 *
 * `network.configuration.update` is sent with only the fields that differ, and only the ones of `NetworkConfigPatch`: never the proxy (it can hold a
 * password), the hosts file, the service announcements or the activity filter. Everything is checked against a freshly read state (`settingsBlocked`,
 * `routeBlocked`) and a part TrueNAS could not answer stops the change. A change of the host name or a gateway needs the current host name typed.
 */
import { gatewayProblem, normalizeDraft, RISKY_SETTINGS, routeProblems, settingsChanged, settingsPatch, settingsProblems, type RouteDraft, type SettingsDraft } from '../net-edit.ts';
import type { NetworkResponse } from '../network.ts';
import { draftOf } from '../net-edit.ts';
import { asObject } from './dataset-writes.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export type NetSimpleAction = 'net-settings' | 'route-create' | 'route-update' | 'route-delete';

export type NetSimpleInput =
	| { action: 'net-settings'; settings: SettingsDraft; confirm: string }
	| { action: 'route-create'; route: RouteDraft }
	| { action: 'route-update'; id: number; route: RouteDraft }
	| { action: 'route-delete'; id: number };

const text = (v: unknown, what: string): string => {
	if (typeof v !== 'string') throw new InputError(`${what} must be text.`);
	return v;
};
const list = (v: unknown, what: string): string[] => {
	if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new InputError(`${what} must be a list of text.`);
	return v as string[];
};
const id = (v: unknown): number => {
	if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new InputError('Pick a route.');
	return v;
};

export function parseRoute(raw: unknown): RouteDraft {
	const o = asObject(raw, ['destination', 'gateway', 'description']);
	return { destination: text(o.destination, 'The destination').trim(), gateway: text(o.gateway, 'The gateway').trim(), description: text(o.description ?? '', 'The description').trim() };
}

export function parseSettings(raw: unknown): SettingsDraft {
	const o = asObject(raw, ['hostname', 'domain', 'gateway4', 'gateway6', 'nameservers', 'searchDomains']);
	return normalizeDraft({
		hostname: text(o.hostname, 'The host name'),
		domain: text(o.domain, 'The domain'),
		gateway4: text(o.gateway4 ?? '', 'The IPv4 gateway'),
		gateway6: text(o.gateway6 ?? '', 'The IPv6 gateway'),
		nameservers: list(o.nameservers ?? [], 'The name servers'),
		searchDomains: list(o.searchDomains ?? [], 'The search domains')
	});
}

export function parseNetSimpleInput(raw: unknown): NetSimpleInput {
	const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
	if (!o) throw new InputError('Expected a JSON object.');
	switch (o.action) {
		case 'net-settings': {
			const b = asObject(o, ['action', 'settings', 'confirm']);
			return { action: 'net-settings', settings: parseSettings(b.settings), confirm: text(b.confirm ?? '', 'confirm').trim() };
		}
		case 'route-create': {
			const b = asObject(o, ['action', 'route']);
			return { action: 'route-create', route: parseRoute(b.route) };
		}
		case 'route-update': {
			const b = asObject(o, ['action', 'id', 'route']);
			return { action: 'route-update', id: id(b.id), route: parseRoute(b.route) };
		}
		case 'route-delete': {
			const b = asObject(o, ['action', 'id']);
			return { action: 'route-delete', id: id(b.id) };
		}
		default:
			throw new InputError('Unknown network action.');
	}
}

/** What a check needs: the network as just read, with every part TrueNAS answered. */
export type NetState = Pick<NetworkResponse, 'interfaces' | 'settings' | 'routes' | 'problems'>;

/** Why the change can't be made, given the state as just read (null: it can). */
export function netSimpleBlocked(input: NetSimpleInput, state: NetState): string | null {
	if (input.action === 'net-settings') {
		if (!state.settings) return 'The current network settings could not be read, so nothing is changed.';
		if (state.problems.some((p) => p.startsWith('Interfaces'))) return 'The interfaces could not be read, so the gateway can not be checked. Try again.';
		const current = draftOf(state.settings);
		const problems = settingsProblems(input.settings);
		if (problems.length) return problems[0]!;
		const changed = settingsChanged(current, input.settings);
		if (!changed.length) return 'Nothing to change.';
		if (changed.some((c) => RISKY_SETTINGS.includes(c)) && input.confirm !== (current.hostname || '')) {
			return `Type the server's current host name, ${current.hostname}, to confirm a change of the host name or a gateway.`;
		}
		if (changed.includes('IPv4 gateway')) {
			const why = gatewayProblem(input.settings.gateway4, state.interfaces);
			if (why) return why;
		}
		return null;
	}
	if (!state.routes) return 'The static routes could not be read, so nothing is changed.';
	if (input.action === 'route-delete') return state.routes.some((r) => r.id === input.id) ? null : 'That route is no longer there. Reload the list.';
	const problems = routeProblems(input.route);
	if (problems.length) return problems[0]!;
	if (input.action === 'route-update') {
		const was = state.routes.find((r) => r.id === input.id);
		if (!was) return 'That route is no longer there. Reload the list.';
		if (was.destination === input.route.destination && was.gateway === input.route.gateway && was.description === input.route.description) return 'Nothing to change.';
	}
	const same = state.routes.find((r) => r.destination === input.route.destination && r.gateway === input.route.gateway && (input.action === 'route-create' || r.id !== (input as { id: number }).id));
	if (same) return 'There is already a route to that destination through that gateway.';
	return null;
}

const cut = (s: string, n = 400): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Runs a checked change. The audit target says which settings and their new values (none is a secret; who set what is the point of the entry). */
export function runNetSimple(writer: Writer, actor: Actor, input: NetSimpleInput, state: NetState, server: string) {
	if (input.action === 'net-settings') {
		const current = draftOf(state.settings);
		const patch = settingsPatch(current, input.settings);
		const changed = settingsChanged(current, input.settings);
		const next = input.settings;
		const values = changed
			.map((c) =>
				c === 'host name' ? `host name ${next.hostname}` : c === 'domain' ? `domain ${next.domain}` : c === 'IPv4 gateway' ? `IPv4 gateway ${next.gateway4 || 'none'}` : c === 'IPv6 gateway' ? `IPv6 gateway ${next.gateway6 || 'none'}` : c === 'name servers' ? `name servers ${next.nameservers.join(', ') || 'none'}` : `search domains ${next.searchDomains.join(', ') || 'none'}`
			)
			.join('; ');
		return writer.run(actor, 'network.configuration.update', [patch], cut(`network settings of ${server}: ${values}`));
	}
	if (input.action === 'route-create') return writer.run(actor, 'staticroute.create', [{ ...input.route }], cut(`static route to ${input.route.destination} via ${input.route.gateway} on ${server}`));
	if (input.action === 'route-update') {
		const was = state.routes!.find((r) => r.id === input.id)!;
		const patch: { destination?: string; gateway?: string; description?: string } = {};
		if (was.destination !== input.route.destination) patch.destination = input.route.destination;
		if (was.gateway !== input.route.gateway) patch.gateway = input.route.gateway;
		if (was.description !== input.route.description) patch.description = input.route.description;
		return writer.run(actor, 'staticroute.update', [input.id, patch], cut(`static route to ${was.destination} on ${server}: now ${input.route.destination} via ${input.route.gateway}`));
	}
	const was = state.routes!.find((r) => r.id === input.id)!;
	return writer.run(actor, 'staticroute.delete', [input.id], cut(`static route to ${was.destination} via ${was.gateway} on ${server}`));
}
