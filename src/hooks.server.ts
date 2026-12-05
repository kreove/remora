import { json, redirect } from '@sveltejs/kit';
import type { Handle, ServerInit } from '@sveltejs/kit/hooks';
import { decideAccess } from '#lib/server/auth/guard.ts';
import { disposeServices, getAuth, getFiles, getServices } from '#lib/server/instance.ts';

/** Connect to TrueNAS and open the file store (and with it the settings) when the server starts, not on the first page view. */
export const init: ServerInit = async () => {
	getAuth();
	await getServices();
	await getFiles();
};

/** Every request: who is signed in, and whether they may see this path. */
export const handle: Handle = async ({ event, resolve }) => {
	const auth = getAuth();
	event.locals.user = auth.userFrom(event.cookies);
	const access = decideAccess(event.url.pathname, auth.signInRequired, event.locals.user);
	if (access === 'unauthorized') return json({ message: 'Sign in required' }, { status: 401 });
	if (access === 'sign-in') {
		redirect(303, `/auth/login?returnTo=${encodeURIComponent(event.url.pathname + event.url.search)}`);
	}
	return resolve(event);
};

if (import.meta.hot) {
	import.meta.hot.dispose(() => disposeServices());
}
