/**
 * GET  /api/directory                                                 how the directory service stands (everyone signed in; no secret in it)
 * POST /api/directory {"action": "directory-join", "domain", "hostname", "confirm", "accept", "credential": {"username", "password"}}   admins only
 *      /api/directory {"action": "directory-leave", "confirm", "accept", "credential": {"username", "password"}}
 * Joins or leaves an Active Directory domain (see server/directory-writes.ts). The domain administrator's login is for this one request: never stored, logged, audited or
 * returned; at most 5 administrator logins per Remora user per 10 minutes (shared with the setup and power flows). Answers are never cached.
 */
import { json } from '@sveltejs/kit';
import { allowAdminLogin, LOGIN_LIMIT_MESSAGE } from '#lib/server/admin-login.ts';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { waitForJob } from '#lib/server/certificate-writes.ts';
import { directoryBlocked, parseDirectoryInput, runDirectory } from '#lib/server/directory-writes.ts';
import { getHub, getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async () => {
	const hub = await getHub();
	return json(await hub.directory(), { headers: NO_STORE });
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
		const input = parseDirectoryInput(body);
		const info = await hub.directoryInfo();
		const blocked = directoryBlocked(input, info);
		if (blocked || !info) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		const client = writer.client;
		if (!client) throw new InputError('There is no write connection to this server.');
		if (!allowAdminLogin(actor.id)) return json({ message: LOGIN_LIMIT_MESSAGE }, { status: 429, headers: NO_STORE });
		await runDirectory(writer, actor, input, info, (id, ms) => waitForJob(client, id, ms));
		return json({ done: input.action }, { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
