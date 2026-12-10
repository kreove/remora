/**
 * POST /api/system/power {"action": "reboot" | "shutdown", "confirm": "<host name>", "admin": {"username", "password", "otp"?}}   admins only
 * Restarts or shuts down the TrueNAS server this request is for (see server/power.ts). The administrator login is used for this one request
 * and forgotten: never stored, logged, audited or returned. At most 5 administrator logins per Remora user per 10 minutes.
 */
import { json } from '@sveltejs/kit';
import { allowAdminLogin, LOGIN_LIMIT_MESSAGE } from '#lib/server/admin-login.ts';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { connectionTarget, getServices } from '#lib/server/instance.ts';
import { currentServerId } from '#lib/server/context.ts';
import { parsePowerInput, PowerError, powerBlocked, runPower } from '#lib/server/power.ts';
import { InputError } from '#lib/server/shares.ts';
import { PRIMARY_ID } from '#lib/servers.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	try {
		let body: unknown;
		try {
			body = await event.request.json();
		} catch {
			throw new InputError('The request body must be JSON.');
		}
		const input = parsePowerInput(body);
		const { hub } = await getServices();
		const hostname = hub.snapshot().system?.hostname ?? null;
		const blocked = powerBlocked(input, hostname);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		const id = currentServerId();
		const target = await connectionTarget(id);
		if (!target) return json({ message: 'Not done: this server has no address Remora can log in to.' }, { status: 409, headers: NO_STORE });
		if (!allowAdminLogin(actor.id)) return json({ message: LOGIN_LIMIT_MESSAGE }, { status: 429, headers: NO_STORE });
		await runPower({ actor, serverId: id, primary: id === PRIMARY_ID, hostname: hostname!, target, input });
		return json({ ok: true, action: input.action }, { status: 202, headers: NO_STORE });
	} catch (err) {
		if (err instanceof InputError) return json({ message: err.message }, { status: 400, headers: NO_STORE });
		if (err instanceof PowerError) return json({ message: `Not done: ${err.message}` }, { status: 409, headers: NO_STORE });
		return json({ message: 'The request failed.' }, { status: 500, headers: NO_STORE });
	}
};
