/**
 * GET  /api/system/ssh                                              the SSH service settings (everyone signed in)
 * POST /api/system/ssh {"changes": {…}, "acceptCutOff"}             admins only
 * Changes only the fields that differ, refused unless the settings, read fresh from TrueNAS, allow it (see server/ssh-settings.ts). Answers are never cached.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getHub, getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { parseSshSettingsInput, runSshSettings, sshSettingsBlocked } from '#lib/server/ssh-settings.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async () => {
	const hub = await getHub();
	return json(await hub.sshSettings(), { headers: NO_STORE });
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
		const input = parseSshSettingsInput(body);
		const facts = await hub.sshSettings();
		const blocked = sshSettingsBlocked(input, facts);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		await runSshSettings(writer, actor, input, facts);
		return json({ done: 'ssh-update' }, { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
