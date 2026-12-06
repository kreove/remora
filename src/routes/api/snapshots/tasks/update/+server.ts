/**
 * POST /api/snapshots/tasks/update {"id", ...changed fields, "fixateRemovalDate"?, "acceptRetentionChange"?}   admins only
 * Changes a periodic snapshot task: only the fields that differ are sent, never its dataset. Snapshots a task would stop owning
 * keep their removal dates unless the caller turns that off AND accepts it, and a shorter lifetime needs "acceptShortening"
 * (see snapshot-task-writes.ts).
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { parseUpdateTaskInput, planUpdateTask, summarizeRetention, updateTask } from '#lib/server/snapshot-task-writes.ts';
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
		const input = parseUpdateTaskInput(body);
		const plan = planUpdateTask(input, hub.snapshot().snapshotTasks);
		if (plan.shortens && !input.acceptShortening) {
			return json({ message: 'Not changed: a shorter lifetime can remove snapshots that exist now, as soon as the task next runs. Say you accept that, or keep the lifetime.' }, { status: 409 });
		}
		if (plan.retention && !input.fixateRemovalDate) {
			const sum = summarizeRetention(await hub.taskRetention(input.id, plan.data), 0);
			if (sum.snapshots > 0 && !input.acceptRetentionChange) {
				return json(
					{ message: `Not changed: ${sum.snapshots} existing snapshot${sum.snapshots === 1 ? '' : 's'} would no longer belong to this task and would stay until deleted by hand. Keep their removal dates, or accept that.` },
					{ status: 409 }
				);
			}
		}
		await updateTask(writer, actor, plan);
		await hub.refreshSnapshotTasks();
		// the lists show when each snapshot expires, which the task decides
		hub.snapshotsChangedBy([String(plan.task.dataset)]);
		return json({ id: input.id, dataset: String(plan.task.dataset), changed: plan.changed });
	} catch (err) {
		if (err instanceof Blocked) return json({ message: `Not changed: ${err.message}` }, { status: 409 });
		return writeFailure(err);
	}
};
