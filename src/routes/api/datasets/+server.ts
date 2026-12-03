/**
 * One page of the dataset table: GET /api/datasets?offset=0&limit=200&q=media
 * Fetches only the selected fields and ZFS properties, `limit` rows at a time.
 */
import { error, json } from '@sveltejs/kit';
import { getHub } from '#lib/server/instance.ts';
import { MAX_DATASET_PAGE } from '#lib/server/queries.ts';
import type { RequestHandler } from './$types';

function intParam(url: URL, name: string, fallback: number, max: number): number {
	const raw = url.searchParams.get(name);
	if (raw === null) return fallback;
	const n = Number(raw);
	if (!Number.isInteger(n) || n < 0) error(400, `${name} must be a non-negative integer`);
	return Math.min(n, max);
}

export const GET: RequestHandler = async ({ url }) => {
	const offset = intParam(url, 'offset', 0, Number.MAX_SAFE_INTEGER);
	const limit = intParam(url, 'limit', 200, MAX_DATASET_PAGE) || 200;
	const search = url.searchParams.get('q')?.slice(0, 200) || undefined;
	const hub = await getHub();
	try {
		return json(await hub.datasets({ offset, limit, search }), { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		error(503, (err as Error).message);
	}
};
