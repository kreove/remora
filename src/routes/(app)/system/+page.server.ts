import { getHub } from '#lib/server/instance.ts';
import type { SystemResponse } from '#lib/system.ts';
import type { PageServerLoad } from './$types';

/** Which services run and whether TrueNAS has an update. Read-only; read fresh on each load. */
export const load: PageServerLoad = async ({ depends }) => {
	depends('remora:system');
	const hub = await getHub();
	try {
		return { system: await hub.system(), problem: null as string | null };
	} catch (err) {
		return { system: null as SystemResponse | null, problem: (err as Error).message };
	}
};
