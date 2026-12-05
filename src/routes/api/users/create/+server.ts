/**
 * POST /api/users/create {"username", "fullName", "primaryGroup", "groups", "smb", "uid", "password" | "noPassword"}   admins only
 * A new sharing account: no login shell, no home, no sudo. The password is sent to TrueNAS once and is never
 * returned, logged or audited. See user-writes.ts for what is refused.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { Blocked, createUser, parseCreateUserInput, planCreate } from '#lib/server/user-writes.ts';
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
		const input = parseCreateUserInput(body);
		const plan = planCreate(input, await hub.accounts());
		await createUser(writer, actor, plan);
		return json({ username: input.username }, { status: 201 });
	} catch (err) {
		if (err instanceof Blocked) return json({ message: `Not created: ${err.message}` }, { status: 409 });
		return writeFailure(err);
	}
};
