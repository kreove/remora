/**
 * POST /api/alerts {"action": "alert-dismiss" | "alert-restore", "uuid"}   admins only
 * Hides an alert or shows a dismissed one again, checked against a freshly read list. Takes the alert's uuid and nothing else.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { alertBlocked, parseAlertInput, runAlert } from '#lib/server/alert-writes.ts';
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
		const input = parseAlertInput(body);
		const alerts = await hub.refreshAlerts();
		const blocked = alertBlocked(input, alerts);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		const alert = alerts.find((a) => String(a.uuid).toLowerCase() === input.uuid)!;
		await runAlert(writer, actor, input, alert);
		await hub.refreshAlerts();
		return json({ done: input.action });
	} catch (err) {
		return writeFailure(err);
	}
};
