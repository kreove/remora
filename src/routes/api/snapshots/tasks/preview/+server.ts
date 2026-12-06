/**
 * POST /api/snapshots/tasks/preview {"id", ...changed fields}   admins only
 * What the change would do to snapshots that already exist. Reads only: nothing is changed. Answers
 * {"snapshots": n, "datasets": m, "names": [first few], "shortens": bool}: how many snapshots the task would stop owning (TrueNAS's answer),
 * and whether the new lifetime is shorter than the current one (which TrueNAS's answer does not cover).
 */
import { json } from '@sveltejs/kit';
import { requireAdmin } from '#lib/server/auth/require.ts';
import { getHub } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { parseUpdateTaskInput, planUpdateTask, summarizeRetention } from '#lib/server/snapshot-task-writes.ts';
import { Blocked } from '#lib/server/user-writes.ts';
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
		const input = parseUpdateTaskInput(body);
		const plan = planUpdateTask(input, hub.snapshot().snapshotTasks);
		const summary = plan.retention ? summarizeRetention(await hub.taskRetention(input.id, plan.data)) : { snapshots: 0, datasets: 0, names: [] };
		return json({ ...summary, shortens: plan.shortens });
	} catch (err) {
		if (err instanceof Blocked) return json({ message: err.message }, { status: 409 });
		return writeFailure(err);
	}
};
