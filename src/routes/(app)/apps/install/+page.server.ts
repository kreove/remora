import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Admins only: the catalog and installs are for the people who can change things. */
export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.isAdmin) error(403, 'Only members of the admin group can install apps.');
	return {};
};
