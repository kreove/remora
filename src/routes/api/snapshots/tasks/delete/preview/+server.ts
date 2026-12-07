/**
 * POST /api/snapshots/tasks/delete/preview {"id"}   admins only
 * How many snapshots the task made that exist now (TrueNAS's answer), so the dialog can say what happens to them. Reads only.
 * Answers {"snapshots": n, "datasets": m, "names": [first few]}.
 */
import { json } from '@sveltejs/kit';
import { requireAdmin } from '#lib/server/auth/require.ts';
import { getHub } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { summarizeRetention } from '#lib/server/snapshot-task-writes.ts';
import { asObject, Blocked, id } from '#lib/server/user-writes.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	requireAdmin(event);
	const hub = await getHub();
	try {
		let body: unknown;
		try {
			body = await event.request.json();
		} catch {
			throw new InputError('The request body must be JSON.');
		}
		const taskId = id(asObject(body, ['id']).id, 'The task');
		if (!hub.snapshot().snapshotTasks.some((t) => Number(t.id) === taskId)) throw new Blocked('That snapshot task is no longer there. Reload the page.');
		return json(summarizeRetention(await hub.taskDeleteRetention(taskId)));
	} catch (err) {
		if (err instanceof Blocked) return json({ message: err.message }, { status: 409 });
		return writeFailure(err);
	}
};
