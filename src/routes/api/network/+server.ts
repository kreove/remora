/**
 * POST /api/network {"action": …}   admins only
 *
 * `net-settings` (host name, domain, name servers, search domains, gateways) and `route-create|update|delete` (static routes) apply at once, checked against a
 * freshly read state (server/network-writes.ts). Interface changes (`iface-*`) are staged and confirmed with TrueNAS's roll-back timer (server/interface-writes.ts).
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { netSimpleBlocked, parseNetSimpleInput, runNetSimple } from '#lib/server/network-writes.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const { hub, writer } = await getServices();
	try {
		let body: unknown;
		try {
			body = await event.request.json();
		} catch {
			throw new InputError('The request body must be JSON.');
		}
		const input = parseNetSimpleInput(body);
		const state = await hub.network();
		const blocked = netSimpleBlocked(input, state);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		await runNetSimple(writer, actor, input, state, state.settings?.hostname ?? 'this server');
		return json({ done: input.action }, { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		return writeFailure(err);
	}
};
