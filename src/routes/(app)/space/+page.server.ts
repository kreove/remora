import { getHub } from '#lib/server/instance.ts';
import type { SpaceResponse } from '#lib/space.ts';
import type { PageServerLoad } from './$types';

/** Where each pool's space went and how fast it is filling. Read-only; read fresh on each load, which also feeds the history. */
export const load: PageServerLoad = async ({ depends }) => {
	depends('remora:space');
	const hub = await getHub();
	try {
		return { space: await hub.space(), problem: null as string | null };
	} catch (err) {
		return { space: null as SpaceResponse | null, problem: (err as Error).message };
	}
};
