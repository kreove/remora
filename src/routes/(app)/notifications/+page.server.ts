import { error } from '@sveltejs/kit';
import { getNotify } from '#lib/server/instance.ts';
import { DEFAULT_CONFIG, type NotifyView } from '#lib/notify.ts';
import type { PageServerLoad } from './$types';

/** Admins only: where the messages go is a setting, and the page shows what was sent. */
export const load: PageServerLoad = async ({ locals, depends }) => {
	if (!locals.user?.isAdmin) error(403, 'Only members of the admin group can see the notification settings.');
	depends('remora:notifications');
	const notify = await getNotify();
	const view: NotifyView = notify
		? { configured: true, problem: notify.store.problem, config: notify.store.config, passwordSet: notify.store.passwordSet, status: notify.notifier.status() }
		: { configured: false, problem: 'Email notifications are not set up on this Remora (REMORA_NOTIFY_FILE).', config: DEFAULT_CONFIG, passwordSet: false, status: { active: 0, lastCheck: null, log: [] } };
	return { view };
};
