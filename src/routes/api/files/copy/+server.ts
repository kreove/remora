/** POST /api/files/copy {"paths", "dest", "conflict"}   copy items into a folder (admins only). "conflict": "fail" or "rename". */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { conflictMode, fileFailure, filesOr503, onlyKeys, pathList, readBody } from '#lib/server/file-routes.ts';
import { normalizePath } from '#lib/files.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const ops = await filesOr503();
	try {
		const body = await readBody(event);
		onlyKeys(body, ['paths', 'dest', 'conflict']);
		const done = await ops.copy(actor, pathList(body.paths), normalizePath(body.dest), conflictMode(body.conflict, 'rename'));
		return json({ done });
	} catch (err) {
		return fileFailure(err);
	}
};
