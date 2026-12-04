/** POST /api/files/delete {"paths"}   deletes items for good: no recycle bin (admins only). */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { fileFailure, filesOr503, onlyKeys, pathList, readBody } from '#lib/server/file-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const ops = await filesOr503();
	try {
		const body = await readBody(event);
		onlyKeys(body, ['paths']);
		return json({ deleted: await ops.remove(actor, pathList(body.paths)) });
	} catch (err) {
		return fileFailure(err);
	}
};
