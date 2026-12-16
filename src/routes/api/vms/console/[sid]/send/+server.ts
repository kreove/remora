/**
 * POST /api/vms/console/<session>/send   admins only (the person who opened it), a same-origin POST
 * The bytes the browser's noVNC sends to the VM's display (keys, pointer moves). The body is passed on unread.
 */
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getConsoles } from '#lib/server/instance.ts';
import { ConsoleError, MAX_UP_BYTES } from '#lib/server/vm-console.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const declared = Number(event.request.headers.get('content-length') ?? '0');
	if (declared > MAX_UP_BYTES) return new Response('That is too much to send at once.', { status: 413 });
	try {
		const bytes = new Uint8Array(await event.request.arrayBuffer());
		await getConsoles().write(event.params.sid, actor, bytes);
		return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		if (err instanceof ConsoleError) return new Response(err.message, { status: err.status, headers: { 'cache-control': 'no-store' } });
		throw err;
	}
};
