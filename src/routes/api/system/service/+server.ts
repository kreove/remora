/**
 * POST /api/system/service {"service": "cifs" | "nfs", "action": "start" | "stop" | "restart", "confirm": "<service>"}   admins only
 * Starts, stops or restarts the SMB or NFS service. Refused unless the service, read fresh from TrueNAS, is in a state where that
 * makes sense; stop and restart need the service's name typed again (see service-writes.ts).
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getNotify, getServices } from '#lib/server/instance.ts';
import { controlService, parseServiceInput, serviceBlocked } from '#lib/server/service-writes.ts';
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
		const input = parseServiceInput(body);
		const blocked = serviceBlocked(input, await hub.serviceTarget(input.service));
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		// a stop that Remora was asked to do is not something to email about
		if (input.action === 'stop') (await getNotify())?.notifier.expectStopped(input.service);
		await controlService(writer, actor, input);
		return json({ done: input.action });
	} catch (err) {
		return writeFailure(err);
	}
};
