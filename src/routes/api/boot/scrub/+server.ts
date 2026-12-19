/**
 * POST /api/boot/scrub {}   admins only
 * Starts a scrub of the boot pool, refused unless the pool, read fresh from TrueNAS, is online or degraded and not already being scanned (see server/boot-scrub.ts). There is no stop.
 * Answers with the job id (a started scrub is one long job).
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { bootScrubBlocked, parseBootScrubInput, startBootScrub } from '#lib/server/boot-scrub.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const { hub, writer } = await getServices();
	try {
		let body: unknown = {};
		const text = await event.request.text();
		if (text.trim() !== '') {
			try {
				body = JSON.parse(text);
			} catch {
				throw new InputError('The request body must be JSON.');
			}
		}
		parseBootScrubInput(body);
		const blocked = bootScrubBlocked(await hub.bootPool());
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		const run = await startBootScrub(writer, actor);
		return json({ jobId: run.jobId ?? null }, { status: 202 });
	} catch (err) {
		return writeFailure(err);
	}
};
