/**
 * POST /api/snapshots/rollback {"name": "dataset@snap", "confirm": "dataset"}   admins only
 * Returns one dataset to its newest snapshot, destroying everything written since. Refused unless the
 * snapshot is the newest of a freshly read list, the dataset is an ordinary filesystem, and the
 * dataset's name is typed again. No options go to TrueNAS: nothing newer is destroyed, no children,
 * no clones, no force.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { parseRollbackInput, rollbackBlocked, rollbackSnapshot } from '#lib/server/snapshot-writes.ts';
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
		const { dataset, name } = parseRollbackInput(body);
		const detail = await hub.datasetDetail(dataset);
		if (detail.edit_blocked) return json({ message: `Not rolled back: ${detail.edit_blocked}` }, { status: 409 });
		const { snapshots } = await hub.snapshots(dataset, { fresh: true });
		const blocked = rollbackBlocked(name, snapshots);
		if (blocked) return json({ message: `Not rolled back: ${blocked}` }, { status: 409 });
		await rollbackSnapshot(writer, actor, name);
		hub.snapshotsChangedBy([dataset]);
		hub.datasetsChangedByWrite();
		return json({ rolledBack: name });
	} catch (err) {
		if (err instanceof UnknownDataset) return json({ message: err.message }, { status: 404 });
		return writeFailure(err);
	}
};
