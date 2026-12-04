/** GET /api/datasets/item?name=minivault/media   one dataset's settings, children, snapshots and users, read fresh. */
import { error, json } from '@sveltejs/kit';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getHub } from '#lib/server/instance.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
	const name = url.searchParams.get('name')?.trim();
	if (!name) error(400, 'name is required');
	const hub = await getHub();
	try {
		return json(await hub.datasetDetail(name), { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		if (err instanceof UnknownDataset) error(404, err.message);
		error(503, (err as Error).message);
	}
};
