import { getHub } from '#lib/server/instance.ts';
import type { AppsSettingsResponse } from '#lib/apps-settings.ts';
import type { PageServerLoad } from './$types';

/** The Docker service, catalog, images and (for admins) registries. Read fresh on each load; a part TrueNAS can't answer is listed under `problems`. */
export const load: PageServerLoad = async ({ locals, depends }) => {
	depends('remora:apps-settings');
	const hub = await getHub();
	try {
		return { settings: await hub.appsSettings(!!locals.user?.isAdmin), problem: null as string | null };
	} catch (err) {
		return { settings: null as AppsSettingsResponse | null, problem: (err as Error).message };
	}
};
