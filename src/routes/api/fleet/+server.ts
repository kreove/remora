/**
 * GET /api/fleet   signed-in users
 * One summary row per TrueNAS server (state, pools, alerts, what deserves a look), from what each server's hub already holds.
 * Not specific to one server: the same answer whatever `/s/<id>` it is asked under. Never a key.
 */
import { json } from '@sveltejs/kit';
import { buildFleet } from '#lib/server/fleet.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
	return json(await buildFleet(), { headers: { 'cache-control': 'no-store' } });
};
