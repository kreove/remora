/**
 * POST /api/files/upload?dir=/minivault/media&name=photo.jpg[&conflict=rename]
 * The request body is the file itself, streamed to disk (never held in memory). Admins only.
 */
import { json } from '@sveltejs/kit';
import { Readable } from 'node:stream';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { conflictMode, fileFailure, filesOr503 } from '#lib/server/file-routes.ts';
import { FileError } from '#lib/server/files.ts';
import { normalizePath } from '#lib/files.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const ops = await filesOr503();
	try {
		const dir = normalizePath(event.url.searchParams.get('dir') ?? '');
		const name = event.url.searchParams.get('name') ?? '';
		const conflict = conflictMode(event.url.searchParams.get('conflict') ?? undefined, 'fail');
		if (!event.request.body) throw new FileError(400, 'The request has no file.');
		const body = Readable.fromWeb(event.request.body as import('node:stream/web').ReadableStream);
		const result = await ops.upload(actor, dir, name, body, conflict, event.request.signal);
		return json(result, { status: 201 });
	} catch (err) {
		return fileFailure(err);
	}
};
