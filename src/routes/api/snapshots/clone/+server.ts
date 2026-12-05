/**
 * POST /api/snapshots/clone {"name": "dataset@snap", "parent": "pool/other", "newName": "copy"}   admins only
 * Makes a new dataset (parent/newName) from a snapshot. Refused unless the snapshot is still there (freshly
 * read), both datasets are ordinary unencrypted filesystems in the same pool, and the new name is free.
 * Only the snapshot and the new name go to TrueNAS: no properties, and the clone is never promoted.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { cloneBlocked, cloneSnapshot, parseCloneInput } from '#lib/server/snapshot-writes.ts';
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
		const input = parseCloneInput(body);
		const source = await hub.datasetDetail(input.dataset);
		const parent = await hub.datasetDetail(input.parent);
		const blocked = cloneBlocked(source, parent);
		if (blocked) return json({ message: `Not cloned: ${blocked}` }, { status: 409 });
		const { snapshots } = await hub.snapshots(input.dataset, { fresh: true });
		if (!snapshots.some((s) => s.name === input.snapshot)) return json({ message: 'Not cloned: that snapshot is no longer there. Reload the list.' }, { status: 409 });
		try {
			await hub.datasetDetail(input.target);
			return json({ message: `Not cloned: ${input.target} already exists.` }, { status: 409 });
		} catch (err) {
			if (!(err instanceof UnknownDataset)) throw err;
		}
		await cloneSnapshot(writer, actor, input);
		hub.snapshotsChangedBy([input.dataset]);
		hub.datasetsChangedByWrite();
		return json({ dataset: input.target, snapshot: input.snapshot }, { status: 201 });
	} catch (err) {
		if (err instanceof UnknownDataset) return json({ message: err.message }, { status: 404 });
		return writeFailure(err);
	}
};
