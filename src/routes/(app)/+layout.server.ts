import { getAuth, getFiles, getHub } from '#lib/server/instance.ts';
import type { LayoutServerLoad } from './$types';

/** The first paint already has live data; the event stream takes over in the browser. */
export const load: LayoutServerLoad = async ({ locals }) => {
	const auth = getAuth();
	const hub = await getHub();
	const user = locals.user;
	const filesEnabled = Boolean(user?.isAdmin) && (await getFiles()) !== null;
	return {
		filesEnabled,
		snapshot: hub.snapshot(),
		signIn: auth.config.mode,
		viewer: user
			? { name: user.name, username: user.username, isAdmin: user.isAdmin, groupsOverage: user.groupsOverage ?? false }
			: null
	};
};
