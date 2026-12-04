/**
 * GET /api/files/zip?dir=/minivault/media&name=Holiday&name=notes.txt
 * The named items of a folder (folders with everything in them) as one streamed zip (admins only).
 * It is built while it is sent, so there is no size limit and nothing is kept on the server.
 */
import { error } from '@sveltejs/kit';
import { Readable } from 'node:stream';
import { requireAdmin } from '#lib/server/auth/require.ts';
import { describeItems } from '#lib/server/file-ops.ts';
import { fileFailure, filesOr503 } from '#lib/server/file-routes.ts';
import { joinPath, normalizePath } from '#lib/files.ts';
import type { RequestHandler } from './$types';

/** The names travel in the address, so the number is capped; a whole folder is a single name. */
const MAX_NAMES = 100;

export const GET: RequestHandler = async (event) => {
	const actor = requireAdmin(event);
	const ops = await filesOr503();
	try {
		const dir = normalizePath(event.url.searchParams.get('dir') ?? '');
		const names = event.url.searchParams.getAll('name');
		if (names.length > MAX_NAMES) error(400, `Pick at most ${MAX_NAMES} items, or zip the folder that holds them.`);
		const { filename, stream } = await ops.store.archive(dir, names);
		ops.noteDownload(actor, `${describeItems(names.map((n) => joinPath(dir, n)))} (as zip)`);
		return new Response(Readable.toWeb(stream) as ReadableStream, {
			headers: {
				'content-type': 'application/zip',
				'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
				'x-content-type-options': 'nosniff',
				'cache-control': 'no-store'
			}
		});
	} catch (err) {
		if (err && typeof err === 'object' && 'status' in err && 'body' in err) throw err;
		const r = fileFailure(err);
		const body = (await r.json()) as { message: string };
		error(r.status as 400, body.message);
	}
};
