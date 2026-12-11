import { getHub } from '#lib/server/instance.ts';
import type { NvmeResponse } from '#lib/nvmeof.ts';
import type { PageServerLoad } from './$types';

/** Subsystems, namespaces, ports, allowed hosts and sessions. Read fresh on each load. */
export const load: PageServerLoad = async ({ depends }) => {
	depends('remora:nvmeof');
	const hub = await getHub();
	try {
		return { nvme: await hub.nvmeof(), problem: null as string | null };
	} catch (err) {
		return { nvme: null as NvmeResponse | null, problem: (err as Error).message };
	}
};
