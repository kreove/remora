/** POST /api/vms/console/<session>/close   admins only (the person who opened it): ends the console. */
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getConsoles } from '#lib/server/instance.ts';
import { ConsoleError } from '#lib/server/vm-console.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	try {
		getConsoles().closeBy(event.params.sid, actor);
	} catch (err) {
		// Already gone: that is what the caller wanted.
		if (!(err instanceof ConsoleError)) throw err;
	}
	return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
};
