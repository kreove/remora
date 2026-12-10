import { error } from '@sveltejs/kit';
import { currentServerId } from '#lib/server/context.ts';
import { filesConfigured, filesRootFor, getFiles, getHub, listServers } from '#lib/server/instance.ts';
import { PRIMARY_ID } from '#lib/servers.ts';
import type { MountHelp } from '#lib/files-mounts.ts';
import type { PageServerLoad } from './$types';

/** Admins only: the page shows file names and lets them change, upload and download files. */
export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user?.isAdmin) error(403, 'Only members of the admin group can use the file browser.');
	const ops = await getFiles();
	const id = currentServerId();
	// A server whose datasets are not mounted in the pod yet gets what to add to the deployment, written out for its pools.
	let help: MountHelp | null = null;
	const root = filesRootFor(id);
	if (!ops && id !== PRIMARY_ID && root) {
		const info = (await listServers()).find((s) => s.id === id);
		const pools = (await getHub()).snapshot().pools.flatMap((p) => (typeof p.name === 'string' ? [p.name] : []));
		help = { serverId: id, host: info?.host ?? '', root, pools };
	}
	return { configured: ops !== null, filesConfigured: filesConfigured(), help, start: url.searchParams.get('path') ?? '/' };
};
