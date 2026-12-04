import { error } from '@sveltejs/kit';
import { auditStatus, recentAudit } from '#lib/server/audit.ts';
import type { PageServerLoad } from './$types';

/** Admins only: the log says who changed what. */
export const load: PageServerLoad = ({ locals, depends }) => {
	if (!locals.user?.isAdmin) error(403, 'Only members of the admin group can see the audit log.');
	depends('remora:audit');
	return { entries: recentAudit(500), status: auditStatus() };
};
