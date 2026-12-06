/**
 * POST /api/zfs/scrub {"pool": "vault", "action": "START" | "STOP"}   admins only
 * Starts or stops a scrub. Refused unless the pool, read fresh from TrueNAS, is in a state where that makes sense
 * (see scrub-writes.ts). Answers with the job id (a started scrub is one long job).
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { parseScrubInput, scrubBlocked, scrubPool } from '#lib/server/scrub-writes.ts';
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
		const input = parseScrubInput(body);
		const blocked = scrubBlocked(input.action, await hub.scrubTarget(input.pool));
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		const run = await scrubPool(writer, actor, input);
		return json({ jobId: run.jobId ?? null }, { status: 202 });
	} catch (err) {
		return writeFailure(err);
	}
};
