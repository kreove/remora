/** POST /api/files/rename {"path", "name"}   gives one item a new name in its folder (admins only). */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { fileFailure, filesOr503, onlyKeys, readBody } from '#lib/server/file-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const ops = await filesOr503();
	try {
		const body = await readBody(event);
		onlyKeys(body, ['path', 'name']);
		return json({ path: await ops.rename(actor, String(body.path), String(body.name)) });
	} catch (err) {
		return fileFailure(err);
	}
};
