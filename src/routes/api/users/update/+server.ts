/**
 * POST /api/users/update {"id", "fullName"?, "smb"?, "locked"?, "groups"?, "password"?}   admins only
 * Changes one sharing account. Only those fields, and only on accounts with no roles, sudo or login shell. The
 * password is sent to TrueNAS once and is never returned, logged or audited.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { Blocked, parseUpdateUserInput, planUpdate, updateUser } from '#lib/server/user-writes.ts';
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
		const plan = planUpdate(parseUpdateUserInput(body), await hub.accounts());
		await updateUser(writer, actor, plan);
		return json({ username: plan.user.username });
	} catch (err) {
		if (err instanceof Blocked) return json({ message: `Not changed: ${err.message}` }, { status: 409 });
		return writeFailure(err);
	}
};
