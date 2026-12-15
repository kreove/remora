import { getHub } from '#lib/server/instance.ts';
import type { SmbClients, SystemResponse } from '#lib/system.ts';
import type { PageServerLoad } from './$types';

/** Which services run, who is connected and whether TrueNAS has an update. Read-only; read fresh on each load. */
export const load: PageServerLoad = async ({ locals, depends }) => {
	depends('remora:system');
	const hub = await getHub();
	try {
		// Account names are for admins only, like the Users page, so they are dropped here and not merely hidden.
		const [system, smb] = await Promise.all([hub.system(), hub.smbClients(Boolean(locals.user?.isAdmin))]);
		return { system, smb: smb as SmbClients | null, problem: null as string | null };
	} catch (err) {
		return { system: null as SystemResponse | null, smb: null as SmbClients | null, problem: (err as Error).message };
	}
};
