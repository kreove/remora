import { getHub } from '#lib/server/instance.ts';
import type { NetworkResponse } from '#lib/network.ts';
import type { PageServerLoad } from './$types';

/** Interfaces, network settings and certificates. Read-only; read fresh on each load. */
export const load: PageServerLoad = async ({ depends }) => {
	depends('remora:network');
	const hub = await getHub();
	try {
		return { network: await hub.network(), problem: null as string | null };
	} catch (err) {
		return { network: null as NetworkResponse | null, problem: (err as Error).message };
	}
};
