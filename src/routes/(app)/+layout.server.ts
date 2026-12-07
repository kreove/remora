import { NAV_COOKIE, parseCollapsed } from '#lib/nav.ts';
import { currentServerId } from '#lib/server/context.ts';
import { buildFleet } from '#lib/server/fleet.ts';
import { getAuth, getFiles, getHub, listServers, secretExpiresAt } from '#lib/server/instance.ts';
import type { LayoutServerLoad } from './$types';

/** The first paint already has live data; the event stream takes over in the browser. */
export const load: LayoutServerLoad = async ({ locals, cookies }) => {
	const auth = getAuth();
	const hub = await getHub();
	const user = locals.user;
	const filesEnabled = Boolean(user?.isAdmin) && (await getFiles()) !== null;
	return {
		filesEnabled,
		// Which TrueNAS server this page is for, all the servers, and how each is doing (the first paint; the layout keeps it fresh).
		serverId: currentServerId(),
		servers: await listServers(),
		fleet: await buildFleet(),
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
