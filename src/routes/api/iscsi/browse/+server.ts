/**
 * GET /api/iscsi/browse?path=/mnt/tank   admins only: the sub-folders of that folder (names of directories only, nothing hidden or internal),
 * for the folder picker of the file-extent form. Only /mnt and what is below it.
 */
import { error, json } from '@sveltejs/kit';
import { browsePathProblem } from '#lib/iscsi.ts';
import { requireAdmin } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const path = (event.url.searchParams.get('path') ?? '/mnt').trim();
	const bad = browsePathProblem(path);
	if (bad) error(400, bad);
	const { hub } = await getServices();
	try {
		return json(await hub.listFolders(path), { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		error(502, `Could not read ${path}: ${(err as Error).message}`);
	}
};
