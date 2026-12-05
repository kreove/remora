/**
 * POST /api/groups/update {"id", "smb"?, "users"?}   admins only
 * Changes a sharing group's SMB flag and its members. Members Remora doesn't manage stay. See group-writes.ts.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { parseUpdateGroupInput, planUpdateGroup, updateGroup } from '#lib/server/group-writes.ts';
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
		const plan = planUpdateGroup(parseUpdateGroupInput(body), await hub.accounts());
		await updateGroup(writer, actor, plan);
		return json({ group: plan.group.name });
	} catch (err) {
		if (err instanceof Blocked) return json({ message: `Not changed: ${err.message}` }, { status: 409 });
		return writeFailure(err);
	}
};
