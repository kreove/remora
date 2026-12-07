/**
 * POST /api/notifications/test {settings..., "password"?: "<new>"}   admins only
 * Sends one test message with the settings as they are in the form (the stored password is used unless a new one is given), without
 * saving anything. Answers {"sent": true} or the mail server's own error, so a wrong setting shows up before it matters.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { audit } from '#lib/server/audit.ts';
import { getNotify } from '#lib/server/instance.ts';
import { parseConfig } from '#lib/notify.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const notify = await getNotify();
	if (!notify) return json({ message: 'Email notifications are not set up on this Remora (REMORA_NOTIFY_FILE).' }, { status: 409 });
	let body: Record<string, unknown>;
	try {
		const raw = await event.request.json();
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error();
		body = raw as Record<string, unknown>;
	} catch {
		return json({ message: 'The request body must be a JSON object.' }, { status: 400 });
	}
	// a test needs a server, a sender and a recipient even when notifications are still switched off
	const { config, problems } = parseConfig({ ...body, enabled: true });
	if (problems.length) return json({ message: problems[0] }, { status: 400 });
	const password = typeof body.password === 'string' && body.password !== '' ? body.password : notify.store.secret;
	if (config.username && !password) return json({ message: 'A user name needs a password.' }, { status: 400 });
	const base = { user: actor, method: 'remora.notify', action: 'send test email', target: `to ${config.to.length} recipient${config.to.length === 1 ? '' : 's'} through ${config.host}:${config.port}` };
	try {
		await notify.notifier.sendTest(config, config.username ? password : null);
		audit({ ...base, outcome: 'ok' });
		return json({ sent: true });
	} catch (err) {
		audit({ ...base, outcome: 'failed', error: (err as Error).message });
		return json({ message: `The test message was not sent: ${(err as Error).message}` }, { status: 502 });
	}
};
