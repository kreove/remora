import { getHub } from '#lib/server/instance.ts';
import type { ZfsResponse } from '#lib/zfs.ts';
import type { PageServerLoad } from './$types';

/** Pool status and settings, read-only: health, scrub, vdev layout and disks, pool properties, the root dataset's settings. Read fresh on each load. */
export const load: PageServerLoad = async ({ depends }) => {
	depends('remora:zfs');
	const hub = await getHub();
	try {
		return { zfs: await hub.zfs(), problem: null as string | null };
	} catch (err) {
		return { zfs: null as ZfsResponse | null, problem: (err as Error).message };
	}
};
