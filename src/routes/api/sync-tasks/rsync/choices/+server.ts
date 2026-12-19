/**
 * GET /api/sync-tasks/rsync/choices   admins: what the New rsync task form offers (this server's pools, the accounts a task may run as, the SSH connections that exist).
 * Account names are for admins only. Never a key or a host key.
 */
import { json } from '@sveltejs/kit';
import { requireAdmin } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { rsyncChoices } from '#lib/server/rsync-state.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const { hub } = await getServices();
	return json(await rsyncChoices(hub), { headers: { 'cache-control': 'no-store' } });
};
