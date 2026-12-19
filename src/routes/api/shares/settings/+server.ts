/**
 * GET  /api/shares/settings                                                            the SMB and NFS service settings (everyone signed in)
 * POST /api/shares/settings {"action": "smb-update", "changes": {…}, "acceptDisconnect", "acceptInsecure"}   admins only
 *      /api/shares/settings {"action": "nfs-update", "changes": {…}, "acceptRestart", "confirm"}
 * Changes only the fields that differ, each refused unless the settings, read fresh from TrueNAS, allow it (see server/share-settings.ts).
 * Answers are never cached.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getHub, getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { parseShareSettingsInput, runShareSettings, shareSettingsBlocked } from '#lib/server/share-settings.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async () => {
	const hub = await getHub();
	return json(await hub.shareSettings(), { headers: NO_STORE });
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
		const input = parseShareSettingsInput(body);
		const facts = await hub.shareSettings();
		const blocked = shareSettingsBlocked(input, facts);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		await runShareSettings(writer, actor, input, facts);
		return json({ done: input.action }, { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
