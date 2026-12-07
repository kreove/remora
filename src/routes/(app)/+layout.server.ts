import { NAV_COOKIE, parseCollapsed } from '#lib/nav.ts';
import { getAuth, getFiles, getHub, secretExpiresAt } from '#lib/server/instance.ts';
import type { LayoutServerLoad } from './$types';

/** The first paint already has live data; the event stream takes over in the browser. */
export const load: LayoutServerLoad = async ({ locals, cookies }) => {
	const auth = getAuth();
	const hub = await getHub();
	const user = locals.user;
	const filesEnabled = Boolean(user?.isAdmin) && (await getFiles()) !== null;
	return {
		filesEnabled,
		// Which menu groups the person closed (a cookie, so the first paint already has them closed).
		navCollapsed: parseCollapsed(cookies.get(NAV_COOKIE) ?? null),
		// Only admins can do anything about it (and only they sign in to a page that can warn them).
		secretExpiresAt: user?.isAdmin ? secretExpiresAt() : null,
		snapshot: hub.snapshot(),
		signIn: auth.config.mode,
		viewer: user
			? { name: user.name, username: user.username, isAdmin: user.isAdmin, groupsOverage: user.groupsOverage ?? false }
			: null
	};
};
