/**
 * POST /api/snapshots/tasks/delete {"id", "confirm": <the task's dataset>, "fixateRemovalDate"?}   admins only
 * Deletes a periodic snapshot task. Sends only the id and fixate_removal_date (default true: the snapshots it made keep their removal
 * dates). No snapshot is deleted by this call. The dataset is typed again and checked on the server (see snapshot-task-writes.ts).
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { deleteTask, parseDeleteTaskInput, planDeleteTask } from '#lib/server/snapshot-task-writes.ts';
import { Blocked } from '#lib/server/user-writes.ts';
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
		// the list is re-read first, so a task that changed or went away in TrueNAS is noticed
		await hub.refreshSnapshotTasks();
		const plan = planDeleteTask(parseDeleteTaskInput(body), hub.snapshot().snapshotTasks);
		await deleteTask(writer, actor, plan);
		await hub.refreshSnapshotTasks();
		hub.snapshotsChangedBy([String(plan.task.dataset)]);
		return json({ id: Number(plan.task.id), dataset: String(plan.task.dataset) });
	} catch (err) {
		if (err instanceof Blocked) return json({ message: `Not deleted: ${err.message}` }, { status: 409 });
		return writeFailure(err);
	}
};
