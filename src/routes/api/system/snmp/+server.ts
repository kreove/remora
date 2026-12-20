/**
 * GET  /api/system/snmp                                              the SNMP service settings (everyone signed in)
 * POST /api/system/snmp {"changes": {…}, "community"?, "v3Password"?, "v3PrivPassphrase"?, "acceptPublicCommunity"}             admins only
 * Changes only the fields that differ, refused unless the settings, read fresh from TrueNAS, allow it (see server/snmp-settings.ts). Answers are never cached.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getHub, getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { parseSnmpSettingsInput, runSnmpSettings, snmpSettingsBlocked } from '#lib/server/snmp-settings.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async () => {
	const hub = await getHub();
	return json(await hub.snmpSettings(), { headers: NO_STORE });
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
		const input = parseSnmpSettingsInput(body);
		const facts = await hub.snmpSettings();
		const blocked = snmpSettingsBlocked(input, facts);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		await runSnmpSettings(writer, actor, input, facts);
		return json({ done: 'snmp-update' }, { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
