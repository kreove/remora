/**
 * GET /api/overview   signed-in users
 * What the Overview page shows besides the live figures: a digest of services, updates, disks, quotas, certificates and pool growth
 * (see server/glance.ts), and, for admins only, the newest entries of the audit log. Read-only; cached 30 seconds per server.
 */
import { json } from '@sveltejs/kit';
import { recentAudit } from '#lib/server/audit.ts';
import { getServices } from '#lib/server/instance.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const { hub } = await getServices();
	const glance = await hub.glance();
	// 'requested' lines only announce the line that follows them, so they are left out
	const audit = event.locals.user?.isAdmin ? recentAudit(40).filter((e) => e.outcome !== 'requested').slice(0, 6) : null;
	return json({ glance, audit }, { headers: { 'cache-control': 'no-store' } });
};
