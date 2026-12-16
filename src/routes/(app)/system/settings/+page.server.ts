import { getHub } from '#lib/server/instance.ts';
import type { SysSettingsResponse } from '#lib/sys-settings.ts';
import type { PageServerLoad } from './$types';

/** Time zone and keyboard, NTP servers, web interface access and two switches. Read fresh on each load; a part TrueNAS can't answer is listed under `problems`. */
export const load: PageServerLoad = async ({ depends }) => {
	depends('remora:sys-settings');
	const hub = await getHub();
	try {
		return { settings: await hub.sysSettings(), problem: null as string | null };
	} catch (err) {
		return { settings: null as SysSettingsResponse | null, problem: (err as Error).message };
	}
};
