import { error } from '@sveltejs/kit';
import { getFiles } from '#lib/server/instance.ts';
import type { PageServerLoad } from './$types';

/** Admins only: the page shows file names and lets them change, upload and download files. */
export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user?.isAdmin) error(403, 'Only members of the admin group can use the file browser.');
	const ops = await getFiles();
	return { configured: ops !== null, start: url.searchParams.get('path') ?? '/' };
};
