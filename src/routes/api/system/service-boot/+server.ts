/**
 * POST /api/system/service-boot {"service": "cifs" | "nfs", "enable": true | false}   admins only
 * Changes whether the SMB or NFS service starts when the server boots. It does not start or stop the service now. Refused when the
 * service, read fresh from TrueNAS, already has that setting (see service-writes.ts).
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { parseServiceBootInput, serviceBootBlocked, setServiceBoot } from '#lib/server/service-writes.ts';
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
		const input = parseServiceBootInput(body);
		const blocked = serviceBootBlocked(input, await hub.serviceTarget(input.service));
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		await setServiceBoot(writer, actor, input);
		return json({ enable: input.enable });
	} catch (err) {
		return writeFailure(err);
	}
};
