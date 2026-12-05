/**
 * POST /api/groups/create {"name", "smb", "gid", "users"}   admins only
 * A new sharing group, with no sudo and no roles. See group-writes.ts for what is refused.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { createGroup, parseCreateGroupInput, planCreateGroup } from '#lib/server/group-writes.ts';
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
		const input = parseCreateGroupInput(body);
		await createGroup(writer, actor, planCreateGroup(input, await hub.accounts()));
		return json({ group: input.name }, { status: 201 });
	} catch (err) {
		if (err instanceof Blocked) return json({ message: `Not created: ${err.message}` }, { status: 409 });
		return writeFailure(err);
	}
};
