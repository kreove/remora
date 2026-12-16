/**
 * GET /api/vms/console/<session>/stream   admins only (the person who opened it)
 * The bytes the VM's display sends, as one long response. Closing the response ends the console.
 */
import { requireAdmin } from '#lib/server/auth/require.ts';
import { getConsoles } from '#lib/server/instance.ts';
import { ConsoleError } from '#lib/server/vm-console.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const actor = requireAdmin(event);
	const sessions = getConsoles();
	try {
		const stream = sessions.attach(event.params.sid, actor);
		event.request.signal.addEventListener('abort', () => sessions.close(event.params.sid, 'the browser disconnected'));
		return new Response(stream, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' } });
	} catch (err) {
		if (err instanceof ConsoleError) return new Response(err.message, { status: err.status, headers: { 'cache-control': 'no-store' } });
		throw err;
	}
};
