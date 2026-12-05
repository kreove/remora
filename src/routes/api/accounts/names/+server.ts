/**
 * GET /api/accounts/names   admins only
 * The users and groups an ACL entry can name (name and a hint), for the picker in the ACL editor. Names only:
 * no password data, shells, roles or other account details.
 */
import { error, json } from '@sveltejs/kit';
import { aclNames } from '#lib/accounts.ts';
import { requireAdmin } from '#lib/server/auth/require.ts';
import { getHub } from '#lib/server/instance.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const hub = await getHub();
	try {
		return json(aclNames(await hub.accounts()), { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		error(503, (err as Error).message);
	}
};
