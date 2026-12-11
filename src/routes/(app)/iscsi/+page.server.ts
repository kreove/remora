import { getHub } from '#lib/server/instance.ts';
import type { IscsiResponse } from '#lib/iscsi.ts';
import type { PageServerLoad } from './$types';

/** Targets, extents, portals, initiator groups, CHAP credentials and sessions. Read fresh on each load. */
export const load: PageServerLoad = async ({ depends }) => {
	depends('remora:iscsi');
	const hub = await getHub();
	try {
		return { iscsi: await hub.iscsi(), problem: null as string | null };
	} catch (err) {
		return { iscsi: null as IscsiResponse | null, problem: (err as Error).message };
	}
};
