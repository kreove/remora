/** POST /api/files/mkdir {"parent", "name"}   a new folder (admins only). */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { fileFailure, filesOr503, onlyKeys, readBody } from '#lib/server/file-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const ops = await filesOr503();
	try {
		const body = await readBody(event);
		onlyKeys(body, ['parent', 'name']);
		const path = await ops.mkdir(actor, String(body.parent), String(body.name));
		return json({ path }, { status: 201 });
	} catch (err) {
		return fileFailure(err);
	}
};
