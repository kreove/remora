import { getHub } from '#lib/server/instance.ts';
import type { VmsResponse } from '#lib/vms.ts';
import type { PageServerLoad } from './$types';

/** The virtual machines, their devices and the host's capacity (read-only). Read fresh on each load; a part TrueNAS can't answer is listed under `problems`. */
export const load: PageServerLoad = async ({ depends }) => {
	depends('remora:vms');
	const hub = await getHub();
	try {
		return { vms: await hub.vms(), problem: null as string | null };
	} catch (err) {
		return { vms: null as VmsResponse | null, problem: (err as Error).message };
	}
};
