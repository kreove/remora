/**
 * Signs out of Remora. Only Remora's session ends: signing out of Entra would end every
 * Microsoft session in the browser, which is not this app's call.
 */
import { error, redirect } from '@sveltejs/kit';
import { SESSION_COOKIE } from '#lib/server/auth/service.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, url, cookies }) => {
	if (request.headers.get('origin') !== url.origin) error(403, 'Cross-origin request refused');
	cookies.delete(SESSION_COOKIE, { path: '/' });
	redirect(303, '/auth/signed-out');
};
