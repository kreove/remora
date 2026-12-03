/** What upgrading an app would change: GET /api/apps/<name>/upgrade-summary (read-only). */
import { error, json } from '@sveltejs/kit';
import { getHub } from '#lib/server/instance.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params }) => {
	const hub = await getHub();
	try {
		return json(await hub.upgradeSummary(params.name), { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		error(502, (err as Error).message);
	}
};
