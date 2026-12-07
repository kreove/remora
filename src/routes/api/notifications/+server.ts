/**
 * GET  /api/notifications                                                              admins only
 * POST /api/notifications {settings..., "password"?: "<new>", "clearPassword"?: true}   admins only
 * The email notification settings (see lib/notify.ts). The SMTP password can be set or removed but is never sent back: the answer
 * only says whether one is stored. Every change is audited by field name, never by value.
 */
import { json } from '@sveltejs/kit';
import { requireAdmin, requireWriteAccess } from '#lib/server/auth/require.ts';
import { getNotify } from '#lib/server/instance.ts';
import { NotifyError, type PasswordChange } from '#lib/server/notify-store.ts';
import { DEFAULT_CONFIG, parseConfig, type NotifyView } from '#lib/notify.ts';
import type { RequestHandler } from './$types';

async function view(): Promise<NotifyView> {
	const notify = await getNotify();
	if (!notify) {
		return { configured: false, problem: 'Email notifications are not set up on this Remora (REMORA_NOTIFY_FILE).', config: DEFAULT_CONFIG, passwordSet: false, status: { active: 0, lastCheck: null, log: [] } };
	}
	return { configured: true, problem: notify.store.problem, config: notify.store.config, passwordSet: notify.store.passwordSet, status: notify.notifier.status() };
}

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	return json(await view(), { headers: NO_STORE });
};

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
	const known = ['enabled', 'host', 'port', 'security', 'username', 'from', 'to', 'events', 'minAlertLevel', 'tellWhenCleared', 'weekly', 'password', 'clearPassword'];
	const extra = Object.keys(body).filter((k) => !known.includes(k));
	if (extra.length) return json({ message: `Not accepted here: ${extra.join(', ')}.` }, { status: 400 });
	const { config, problems } = parseConfig(body);
	if (problems.length) return json({ message: problems[0], problems }, { status: 400 });
	let password: PasswordChange = null;
	if (body.clearPassword === true) password = { clear: true };
	else if (typeof body.password === 'string' && body.password !== '') {
		if (body.password.length > 500) return json({ message: 'The password is too long.' }, { status: 400 });
		password = { set: body.password };
	}
	// A user name without a password can't sign in: say so now and not when the first message fails.
	const willHavePassword = password && 'set' in password ? true : password && 'clear' in password ? false : notify.store.passwordSet;
	if (config.enabled && config.username && !willHavePassword) return json({ message: 'A user name needs a password. Enter one, or leave the user name empty if the server needs no sign-in.' }, { status: 400 });
	try {
		await notify.store.save(actor, config, password);
		return json(await view(), { headers: NO_STORE });
	} catch (err) {
		if (err instanceof NotifyError) return json({ message: err.message }, { status: 503 });
		return json({ message: (err as Error).message }, { status: 500 });
	}
};
