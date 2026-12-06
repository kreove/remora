/** The versions an app can be rolled back to: GET /api/apps/<name>/rollback-versions (read-only, admins only). */
import { error, json } from '@sveltejs/kit';
import { requireAdmin } from '#lib/server/auth/require.ts';
import { getHub } from '#lib/server/instance.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const hub = await getHub();
	try {
		return json({ versions: await hub.rollbackVersions(event.params.name) }, { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		error(502, (err as Error).message);
	}
};
