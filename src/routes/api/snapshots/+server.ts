/**
 * The snapshots of one dataset, newest first: GET /api/snapshots?dataset=vault/media
 * Only datasets on the box's own pools, by exact name.
 */
import { error, json } from '@sveltejs/kit';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getHub } from '#lib/server/instance.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
	const dataset = url.searchParams.get('dataset')?.trim();
	if (!dataset) error(400, 'dataset is required');
	const hub = await getHub();
	try {
		return json(await hub.snapshots(dataset), { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		if (err instanceof UnknownDataset) error(404, err.message);
		error(503, (err as Error).message);
	}
};
