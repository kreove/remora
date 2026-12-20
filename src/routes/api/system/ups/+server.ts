/**
 * GET  /api/system/ups                                              the UPS service settings (everyone signed in)
 * POST /api/system/ups {"changes": {…}, "monitorPassword"?, "acceptEarlierShutdown", "acceptRestart"}             admins only
 * Changes only the fields that differ, refused unless the settings, read fresh from TrueNAS, allow it (see server/ups-settings.ts). Answers are never cached.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getHub, getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { parseUpsSettingsInput, runUpsSettings, upsSettingsBlocked } from '#lib/server/ups-settings.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async () => {
	const hub = await getHub();
	return json(await hub.upsSettings(), { headers: NO_STORE });
};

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
		const input = parseUpsSettingsInput(body);
		const facts = await hub.upsSettings();
		const blocked = upsSettingsBlocked(input, facts);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		await runUpsSettings(writer, actor, input, facts);
		return json({ done: 'ups-update' }, { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
