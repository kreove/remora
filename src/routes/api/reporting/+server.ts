/** GET /api/reporting?range=DAY&group=system   history of one group of graphs (system, network or disks) for a range. Read-only. */
import { error, json } from '@sveltejs/kit';
import { getHub } from '#lib/server/instance.ts';
import { isGroup, isRange } from '#lib/reporting.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
	const range = url.searchParams.get('range') ?? 'DAY';
	const group = url.searchParams.get('group') ?? 'system';
	if (!isRange(range)) error(400, 'range must be HOUR, DAY, WEEK, MONTH or YEAR');
	if (!isGroup(group)) error(400, 'group must be system, network or disks');
	const hub = await getHub();
	try {
		return json(await hub.reporting(range, group), { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		error(503, (err as Error).message);
	}
};
