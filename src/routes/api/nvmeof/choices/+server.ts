/**
 * GET /api/nvmeof/choices   admins only: the zvols TrueNAS offers for a new namespace and the addresses a TCP port may use (for the forms).
 */
import { error, json } from '@sveltejs/kit';
import { requireAdmin } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const { hub } = await getServices();
	try {
		return json(await hub.nvmeChoices(), { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		error(503, (err as Error).message);
	}
};
