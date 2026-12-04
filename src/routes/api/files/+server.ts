/** GET /api/files?path=/minivault/media   the entries of one folder (admins only). */
import { json } from '@sveltejs/kit';
import { requireAdmin } from '#lib/server/auth/require.ts';
import { fileFailure, filesOr503 } from '#lib/server/file-routes.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const ops = await filesOr503();
	const path = event.url.searchParams.get('path') ?? '/';
	try {
		return json(await ops.store.list(path), { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		return fileFailure(err);
	}
};
