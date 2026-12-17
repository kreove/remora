import { getHub } from '#lib/server/instance.ts';
import type { PageServerLoad } from './$types';

/** How the directory service stands (read-only here; the join and leave dialogs are for admins). Read fresh on each load. */
export const load: PageServerLoad = async ({ depends }) => {
	depends('remora:directory');
	const hub = await getHub();
	return { directory: await hub.directory() };
};
