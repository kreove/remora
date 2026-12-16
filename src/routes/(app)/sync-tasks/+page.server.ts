import { getHub } from '#lib/server/instance.ts';
import type { SyncTasksResponse } from '#lib/sync-tasks.ts';
import type { PageServerLoad } from './$types';

/** The cloud sync and rsync tasks (read-only). Read fresh on each load; a part TrueNAS can't answer is listed under `problems`. */
export const load: PageServerLoad = async ({ depends }) => {
	depends('remora:sync-tasks');
	const hub = await getHub();
	try {
		return { tasks: await hub.syncTasks(), problem: null as string | null };
	} catch (err) {
		return { tasks: null as SyncTasksResponse | null, problem: (err as Error).message };
	}
};
