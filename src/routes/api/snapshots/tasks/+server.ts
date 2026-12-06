/**
 * POST /api/snapshots/tasks {"dataset", "schedule", "lifetimeValue", "lifetimeUnit", "namingSchema", "recursive", "exclude", "allowEmpty", "enabled"}   admins only
 * Creates a periodic snapshot task. The dataset must be an ordinary filesystem; see snapshot-task-writes.ts.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { createTask, parseCreateTaskInput, planCreateTask } from '#lib/server/snapshot-task-writes.ts';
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
		const input = parseCreateTaskInput(body);
		const detail = await hub.datasetDetail(input.dataset);
		if (detail.edit_blocked) return json({ message: `Not created: ${detail.edit_blocked}` }, { status: 409 });
		const plan = planCreateTask(input, hub.snapshot().snapshotTasks);
		const { result } = await createTask(writer, actor, plan);
		await hub.refreshSnapshotTasks();
		hub.snapshotsChangedBy([input.dataset]);
		return json({ dataset: input.dataset, id: (result as { id?: unknown } | null)?.id ?? null }, { status: 201 });
	} catch (err) {
		if (err instanceof Blocked) return json({ message: `Not created: ${err.message}` }, { status: 409 });
		if (err instanceof UnknownDataset) return json({ message: err.message }, { status: 404 });
		return writeFailure(err);
	}
};
