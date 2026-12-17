/**
 * POST /api/directory/ous {"action": "certificate", "domain"}                                                admins only
 *      /api/directory/ous {"action": "list", "domain", "host", "fingerprint256", "credential": {"username", "password"}}
 * Lists the organizational units of a domain for the join form (see server/directory-ous.ts): first the certificate of one of the domain's controllers (no login), then, once the person
 * has confirmed its fingerprint, the OUs, read over LDAPS with the administrator's login. The login is for this one request: never stored, logged, audited or returned; at most
 * 5 administrator logins per Remora user per 10 minutes (shared with the other flows). Answers are never cached.
 */
import { json } from '@sveltejs/kit';
import { allowAdminLogin, LOGIN_LIMIT_MESSAGE } from '#lib/server/admin-login.ts';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { listDomainOus, parseOuInput, readControllerCertificate } from '#lib/server/directory-ous.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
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
		const input = parseOuInput(body);
		if (input.action === 'certificate') return json(await readControllerCertificate(input.domain), { headers: NO_STORE });
		if (!allowAdminLogin(actor.id)) return json({ message: LOGIN_LIMIT_MESSAGE }, { status: 429, headers: NO_STORE });
		return json(await listDomainOus(actor, input), { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
