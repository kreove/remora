/**
 * GET /api/files/download?path=/minivault/media/a.pdf[&inline=1]   the file, streamed, with byte ranges (admins only).
 * Only a few safe types (images, PDF, plain text, audio, video) are ever shown in the browser (`inline=1`);
 * everything else is always saved, so a file that is really a web page can not run in Remora's origin.
 */
import { error } from '@sveltejs/kit';
import { Readable } from 'node:stream';
import { requireAdmin } from '#lib/server/auth/require.ts';
import { fileFailure, filesOr503 } from '#lib/server/file-routes.ts';
import { contentTypeFor, parseRange } from '#lib/server/file-http.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const actor = requireAdmin(event);
	const ops = await filesOr503();
	try {
		const file = await ops.store.download(event.url.searchParams.get('path') ?? '');
		const type = contentTypeFor(file.name);
		const inline = event.url.searchParams.get('inline') === '1' && type.inline;
		const range = parseRange(event.request.headers.get('range'), file.size);
		if (range === 'unsatisfiable') return new Response(null, { status: 416, headers: { 'content-range': `bytes */${file.size}` } });
		const headers: Record<string, string> = {
			'content-type': inline ? type.type : 'application/octet-stream',
			'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
			'accept-ranges': 'bytes',
			'x-content-type-options': 'nosniff',
			'content-security-policy': "default-src 'none'; sandbox",
			'cache-control': 'no-store',
			'last-modified': new Date(file.modified).toUTCString()
		};
		if (!range) {
			headers['content-length'] = String(file.size);
			if (!event.request.headers.get('range')) ops.noteDownload(actor, event.url.searchParams.get('path') ?? '');
			return new Response(Readable.toWeb(file.open()) as ReadableStream, { status: 200, headers });
		}
		headers['content-length'] = String(range.end - range.start + 1);
		headers['content-range'] = `bytes ${range.start}-${range.end}/${file.size}`;
		return new Response(Readable.toWeb(file.open(range)) as ReadableStream, { status: 206, headers });
	} catch (err) {
		if (err instanceof Response) return err;
		const r = fileFailure(err);
		const body = (await r.json()) as { message: string };
		error(r.status as 400, body.message);
	}
};
