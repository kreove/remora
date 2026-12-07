import { error } from '@sveltejs/kit';
import { getFiles, primaryOnly } from '#lib/server/instance.ts';
import type { PageServerLoad } from './$types';

/** Admins only: the page shows file names and lets them change, upload and download files. */
export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user?.isAdmin) error(403, 'Only members of the admin group can use the file browser.');
	const ops = await getFiles();
	// on another server there is no file browser at all: say so instead of "not set up"
	return { configured: ops !== null, otherServer: primaryOnly(), start: url.searchParams.get('path') ?? '/' };
};
