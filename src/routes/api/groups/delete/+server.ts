/**
 * POST /api/groups/delete {"id", "confirm"}   admins only
 * Deletes one sharing group, with its name typed again. Never deletes users, and is refused for any user's primary group.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { deleteGroup, parseDeleteGroupInput, planDeleteGroup } from '#lib/server/group-writes.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { Blocked } from '#lib/server/user-writes.ts';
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
		const plan = planDeleteGroup(parseDeleteGroupInput(body), await hub.accounts());
		await deleteGroup(writer, actor, plan);
		return json({ deleted: plan.group.name });
	} catch (err) {
		if (err instanceof Blocked) return json({ message: `Not deleted: ${err.message}` }, { status: 409 });
		return writeFailure(err);
	}
};
