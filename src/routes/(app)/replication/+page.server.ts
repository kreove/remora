import { getHub } from '#lib/server/instance.ts';
import type { ReplicationResponse } from '#lib/replication.ts';
import type { PageServerLoad } from './$types';

/** The replication tasks (read-only). Read fresh on each load; a part TrueNAS can't answer is listed under `problems`. */
export const load: PageServerLoad = async ({ depends }) => {
	depends('remora:replication');
	const hub = await getHub();
	try {
		return { replication: await hub.replication(), problem: null as string | null };
	} catch (err) {
		return { replication: null as ReplicationResponse | null, problem: (err as Error).message };
	}
};
