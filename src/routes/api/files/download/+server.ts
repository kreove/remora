/**
 * GET /api/files/download?path=/minivault/media/a.pdf[&inline=1][&preview=1]   the file, streamed, with byte ranges (admins only).
 * Only a few safe types (images, PDF, plain text, audio, video) are ever shown in the browser (`inline=1`), and
 * images, audio and video can be embedded in the preview pane (`preview=1`, sent as an attachment so opening the
 * address saves it). Everything else is always saved, so a file that is really a web page can not run in Remora's origin.
 */
import { error } from '@sveltejs/kit';
import { Readable } from 'node:stream';
import { requireAdmin } from '#lib/server/auth/require.ts';
import { fileFailure, filesOr503 } from '#lib/server/file-routes.ts';
import { downloadHeaders, parseRange } from '#lib/server/file-http.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const actor = requireAdmin(event);
	const ops = await filesOr503();
	try {
		const file = await ops.store.download(event.url.searchParams.get('path') ?? '');
		const range = parseRange(event.request.headers.get('range'), file.size);
		if (range === 'unsatisfiable') return new Response(null, { status: 416, headers: { 'content-range': `bytes */${file.size}` } });
		const headers = downloadHeaders({
			name: file.name,
			size: file.size,
			modified: file.modified,
			inline: event.url.searchParams.get('inline') === '1',
			preview: event.url.searchParams.get('preview') === '1',
			range
		});
		// Whole-file downloads are noted as downloads; the first request of a preview as a preview (see notePreview).
		const shown = event.url.searchParams.get('path') ?? '';
		if (event.url.searchParams.get('preview') === '1') {
			if (!range || range.start === 0) ops.notePreview(actor, shown);
		} else if (!range) ops.noteDownload(actor, shown);
		return new Response(Readable.toWeb(file.open(range ?? undefined)) as ReadableStream, { status: range ? 206 : 200, headers });
	} catch (err) {
		if (err instanceof Response) return err;
		const r = fileFailure(err);
		const body = (await r.json()) as { message: string };
		error(r.status as 400, body.message);
	}
};
