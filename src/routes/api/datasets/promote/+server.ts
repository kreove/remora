/**
 * POST /api/datasets/promote {"name", "confirm", "acceptTaskSnapshots"?}   promotes one clone (admins only).
 * The snapshot the clone came from, and older ones, move to the clone; the dataset it came from becomes the clone. Nothing is copied or deleted.
 */
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { doMove } from '#lib/server/dataset-move-routes.ts';
import { parsePromoteInput } from '#lib/server/dataset-move-writes.ts';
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
		return await doMove(hub, writer, actor, parsePromoteInput(body));
	} catch (err) {
		return writeFailure(err);
	}
};
