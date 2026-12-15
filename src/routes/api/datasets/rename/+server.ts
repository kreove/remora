/**
 * POST /api/datasets/rename {"name", "newName", "confirm"}   renames or moves one filesystem inside its pool (admins only).
 * Only an ordinary, unencrypted one that nothing uses (TrueNAS checks nothing itself, so the checks are in server/dataset-move-writes.ts).
 * Never recursive or forced; the caller types the current name.
 */
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { doMove } from '#lib/server/dataset-move-routes.ts';
import { parseRenameInput } from '#lib/server/dataset-move-writes.ts';
import { getServices } from '#lib/server/instance.ts';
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
		return await doMove(hub, writer, actor, parseRenameInput(body));
	} catch (err) {
		return writeFailure(err);
	}
};
