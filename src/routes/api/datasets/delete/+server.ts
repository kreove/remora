/**
 * POST /api/datasets/delete {"name", "confirm"}   deletes one dataset (admins only).
 * Only an empty one: no datasets below, no snapshots, nothing using it. Never recursive or forced.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { deleteDataset, parseDeleteDatasetInput } from '#lib/server/dataset-writes.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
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
		const { name } = parseDeleteDatasetInput(body);
		const now = await hub.datasetDetail(name);
		if (now.delete_blocked) return json({ message: `Not deleted: ${now.delete_blocked}` }, { status: 409 });
		await deleteDataset(writer, actor, name);
		hub.datasetsChangedByWrite();
		hub.snapshotsChangedBy([name]);
		return json({ deleted: name });
	} catch (err) {
		if (err instanceof UnknownDataset) return json({ message: err.message }, { status: 404 });
		return writeFailure(err);
	}
};
