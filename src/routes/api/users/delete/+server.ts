/**
 * POST /api/users/delete {"id", "confirm", "deleteGroup"}   admins only
 * Deletes one sharing account, with its username typed again. Its files stay (owned by the old UID). It can also
 * remove the account's private group. Refused for accounts with roles, sudo, a login shell or API keys.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { Blocked, deleteUser, parseDeleteUserInput, planDelete } from '#lib/server/user-writes.ts';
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
		const plan = planDelete(parseDeleteUserInput(body), await hub.accounts());
		await deleteUser(writer, actor, plan);
		return json({ deleted: plan.user.username });
	} catch (err) {
		if (err instanceof Blocked) return json({ message: `Not deleted: ${err.message}` }, { status: 409 });
		return writeFailure(err);
	}
};
