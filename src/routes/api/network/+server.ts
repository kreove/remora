/**
 * GET  /api/network   admins: the address Remora uses for this server and whether Remora can change it (a change of the interface that carries it needs that)
 * POST /api/network {"action": …}   admins only
 *
 * `net-settings` (host name, domain, name servers, search domains, gateways) and `route-create|update|delete` (static routes) apply at once, checked against a
 * freshly read state (server/network-writes.ts). `iface-update|create|delete` (addresses, DHCP, VLANs, bonds, bridges) are staged, applied with TrueNAS's
 * roll-back timer and confirmed once Remora has seen them work (server/interface-writes.ts; it can take a minute).
 */
import { json } from '@sveltejs/kit';
import { requireAdmin, requireWriteAccess } from '#lib/server/auth/require.ts';
import { currentServerId } from '#lib/server/context.ts';
import { getServersStore, getServices, getServicesFor, serversSettled } from '#lib/server/instance.ts';
import { ifaceBlocked, IFACE_TIMING, parseIfaceInput, planIface, runIfaceChange, type IfaceEnv } from '#lib/server/interface-writes.ts';
import { interfaceState, pendingChanges } from '#lib/server/network-state.ts';
import { netSimpleBlocked, parseNetSimpleInput, runNetSimple } from '#lib/server/network-writes.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const { hub, writer } = await getServices();
	try {
		const s = await interfaceState(currentServerId(), hub, writer);
		return json({ host: s.host, canSetHost: s.canSetHost, pending: s.pending }, { headers: NO_STORE });
	} catch (err) {
		return json({ message: `TrueNAS could not be asked about the network: ${(err as Error).message}` }, { status: 502, headers: NO_STORE });
	}
};

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const { hub, writer } = await getServices();
	const serverId = currentServerId();
	try {
		let body: unknown;
		try {
			body = await event.request.json();
		} catch {
			throw new InputError('The request body must be JSON.');
		}
		const action = body && typeof body === 'object' ? (body as { action?: unknown }).action : undefined;
		if (typeof action === 'string' && action.startsWith('iface-')) {
			const input = parseIfaceInput(body);
			const state = await interfaceState(serverId, hub, writer);
			const blocked = ifaceBlocked(input, state);
			if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
			const settings = (await hub.network()).settings;
			const plan = planIface(input, state.interfaces, settings?.hostname ?? 'this server');
			const client = writer.client;
			if (!client) throw new InputError('There is no write connection to this server.');
			const store = await getServersStore();
			const env: IfaceEnv = {
				hasPending: async () => (await pendingChanges(writer)) !== false,
				toBeRemoved: () => hub.networkConfigToBeRemoved(),
				currentHost: state.host,
				setHost: async (host) => {
					if (!store) throw new Error("Remora can't change this server's address");
					await store.update(actor, serverId, { host });
					await serversSettled();
				},
				writerReady: async (timeoutMs) => {
					const until = Date.now() + timeoutMs;
					for (;;) {
						const s = await getServicesFor(serverId);
						if (s.writer.availability().enabled) return s.writer;
						if (Date.now() >= until) throw new Error('the write connection did not come back');
						await new Promise((r) => setTimeout(r, 1000));
					}
				},
				readInterfaces: async () => (await (await getServicesFor(serverId)).hub.network()).interfaces,
				sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
				now: Date.now
			};
			await runIfaceChange(writer, actor, plan, env, IFACE_TIMING);
			return json({ done: input.action }, { headers: NO_STORE });
		}
		const input = parseNetSimpleInput(body);
		const state = await hub.network();
		const blocked = netSimpleBlocked(input, state);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		await runNetSimple(writer, actor, input, state, state.settings?.hostname ?? 'this server');
		return json({ done: input.action }, { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
