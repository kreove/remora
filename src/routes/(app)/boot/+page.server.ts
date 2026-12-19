import { getHub } from '#lib/server/instance.ts';
import type { PageServerLoad } from './$types';

/** The boot environments, read fresh on each load (a handful of rows; the buttons are for admins). */
export const load: PageServerLoad = async ({ depends }) => {
	depends('remora:boot');
	const hub = await getHub();
	return { boot: await hub.boot() };
};
