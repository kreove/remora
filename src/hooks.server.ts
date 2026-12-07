import { json, redirect } from '@sveltejs/kit';
import type { Handle, ServerInit } from '@sveltejs/kit/hooks';
import { decideAccess } from '#lib/server/auth/guard.ts';
import { PRIMARY_ID, splitServerPath } from '#lib/servers.ts';
import { runWithServer } from '#lib/server/context.ts';
import { disposeServices, getAuth, getFiles, getServices, hasServer } from '#lib/server/instance.ts';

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
	// /s/<id>/… is a page or call for another TrueNAS server; everything below is decided on the path without the prefix
	const { server, path } = splitServerPath(event.url.pathname);
	const access = decideAccess(path, auth.signInRequired, event.locals.user);
	if (access === 'unauthorized') return json({ message: 'Sign in required' }, { status: 401 });
	if (access === 'sign-in') {
		redirect(303, `/auth/login?returnTo=${encodeURIComponent(event.url.pathname + event.url.search)}`);
	}
	const id = server ?? PRIMARY_ID;
	if (!(await hasServer(id))) {
		return path.startsWith('/api/') ? json({ message: `There is no server "${id}".` }, { status: 404 }) : new Response(`There is no server "${id}".`, { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
	}
	return runWithServer(id, () => resolve(event));
};

if (import.meta.hot) {
	import.meta.hot.dispose(() => disposeServices());
}
