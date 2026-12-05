import { error } from '@sveltejs/kit';
import { getHub } from '#lib/server/instance.ts';
import type { PageServerLoad } from './$types';

/** Admins only: who can log in to the box, with what access. Read-only; never a password hash. */
export const load: PageServerLoad = async ({ locals, depends }) => {
	if (!locals.user?.isAdmin) error(403, 'Only members of the admin group can see the accounts.');
	depends('remora:users');
	const hub = await getHub();
	try {
		return { accounts: await hub.accounts(), problem: null as string | null };
	} catch (err) {
		return { accounts: null, problem: (err as Error).message };
	}
};
