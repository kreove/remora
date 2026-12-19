/**
 * GET  /api/boot                                                                       the boot environments (everyone signed in)
 * POST /api/boot {"action": "boot-keep", "name", "value"}                              admins only
 *      /api/boot {"action": "boot-activate" | "boot-destroy", "name", "confirm"}
 *      /api/boot {"action": "boot-clone", "name", "target"}
 * Keeps, chooses for the next boot, deletes or clones a boot environment, each refused unless the list, read fresh from TrueNAS, allows it (see server/boot-writes.ts).
 * Answers are never cached.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { bootBlocked, parseBootInput, runBoot } from '#lib/server/boot-writes.ts';
import { getHub, getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async () => {
	const hub = await getHub();
	return json(await hub.boot(), { headers: NO_STORE });
};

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
		const input = parseBootInput(body);
		const blocked = bootBlocked(input, await hub.bootEnvironments());
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		await runBoot(writer, actor, input);
		return json({ done: input.action }, { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
