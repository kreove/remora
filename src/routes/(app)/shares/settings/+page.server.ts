import { getHub } from '#lib/server/instance.ts';
import type { PageServerLoad } from './$types';

/** The SMB and NFS service settings, read fresh on each load (two small configurations; the buttons are for admins). */
export const load: PageServerLoad = async ({ depends }) => {
	depends('remora:share-settings');
	const hub = await getHub();
	return { settings: await hub.shareSettings() };
};
