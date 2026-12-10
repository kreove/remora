/**
 * POST /api/system/update {"version", "confirm"}   admins only
 * Installs the TrueNAS update the server offers right now into a new boot environment, **without restarting**: the running system is unchanged
 * until someone restarts it in TrueNAS. The version, read fresh from TrueNAS, must be the one asked for and typed again (see server/update-writes.ts).
 * Answers with the job id.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { installUpdate, parseUpdateInstallInput, updateBlocked } from '#lib/server/update-writes.ts';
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
		const input = parseUpdateInstallInput(body);
		const target = await hub.updateTarget();
		const blocked = updateBlocked(input, target);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		const run = await installUpdate(writer, actor, input, target);
		return json({ jobId: run.jobId ?? null }, { status: 202 });
	} catch (err) {
		return writeFailure(err);
	}
};
