/**
 * POST /api/notifications/summary   admins only
 * Sends the weekly summary now, to the saved recipients, whatever the schedule says. Audited. Answers {"sent": true} or the
 * mail server's own error.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { audit } from '#lib/server/audit.ts';
import { getNotify } from '#lib/server/instance.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const notify = await getNotify();
	if (!notify) return json({ message: 'Email notifications are not set up on this Remora (REMORA_NOTIFY_FILE).' }, { status: 409 });
	const c = notify.store.config;
	if (!c.host || !c.from || !c.to.length) return json({ message: 'Save the mail server, the sender and the recipients first.' }, { status: 409 });
	if (c.username && !notify.store.secret) return json({ message: 'A user name needs a password.' }, { status: 409 });
	const base = { user: actor, method: 'remora.notify', action: 'send weekly summary now', target: `to ${c.to.length} recipient${c.to.length === 1 ? '' : 's'} through ${c.host}:${c.port}` };
	try {
		await notify.notifier.sendSummary();
		audit({ ...base, outcome: 'ok' });
		return json({ sent: true });
	} catch (err) {
		audit({ ...base, outcome: 'failed', error: (err as Error).message });
		return json({ message: `The summary was not sent: ${(err as Error).message}` }, { status: 502 });
	}
};
