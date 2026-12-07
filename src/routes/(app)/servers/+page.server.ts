import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Admins only. The list itself is read through /api/servers (so the page can refresh it); this only keeps others out. */
export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.isAdmin) error(403, 'Only members of the admin group can manage servers.');
	return {};
};
