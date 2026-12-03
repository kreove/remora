/**
 * Liveness of Remora itself (always 200 while the server runs), plus the TrueNAS link state
 * for humans and monitoring. Kept free of host names and error details.
 */
import { json } from '@sveltejs/kit';
import { getHub } from '#lib/server/instance.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
	const hub = await getHub();
	const { state, apiVersion } = hub.connectionStatus();
	return json({ status: 'ok', truenas: state, apiVersion }, { headers: { 'cache-control': 'no-store' } });
};
