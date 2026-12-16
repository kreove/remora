/**
 * POST /api/apps/settings {"action": …}   admins only
 *
 * Docker settings and the apps pool, the catalog's trains and sync, container images (pull, delete) and registry logins, each checked against a freshly read
 * state (server/apps-settings-writes.ts). The calls that are jobs answer with the job id; the page watches Docker's state.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { appsBlocked, parseAppsInput, runApps } from '#lib/server/apps-settings-writes.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const { hub, writer } = await getServices();
	try {
		let body: unknown;
		try {
			body = await event.request.json();
		} catch {
			throw new InputError('The request body must be JSON.');
		}
		const input = parseAppsInput(body);
		const state = await hub.appsSettings(true);
		const blocked = appsBlocked(input, state);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: { 'cache-control': 'no-store' } });
		const run = await runApps(writer, actor, input, state, hub.snapshot().system?.hostname ?? 'this server');
		return json({ done: input.action, jobId: run.jobId ?? null }, { status: run.jobId ? 202 : 200, headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		return writeFailure(err);
	}
};
