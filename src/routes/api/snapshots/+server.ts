/**
 * GET  /api/snapshots?dataset=vault/media   the snapshots of one dataset, newest first
 * POST /api/snapshots {"dataset", "name", "recursive"}   takes a snapshot (admins only)
 * Only datasets on the box's own pools, by exact name.
 */
import { error, json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getHub, getServices } from '#lib/server/instance.ts';
import { createSnapshot, parseCreateSnapshotInput } from '#lib/server/snapshot-writes.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
	const dataset = url.searchParams.get('dataset')?.trim();
	if (!dataset) error(400, 'dataset is required');
	const hub = await getHub();
	try {
		return json(await hub.snapshots(dataset), { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		if (err instanceof UnknownDataset) error(404, err.message);
		error(503, (err as Error).message);
	}
};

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
		const input = parseCreateSnapshotInput(body);
		hub.assertDataset(input.dataset);
		const { result } = await createSnapshot(writer, actor, input);
		hub.snapshotsChangedBy([input.dataset]);
		return json({ snapshot: (result as { name?: unknown }).name ?? `${input.dataset}@${input.name}` }, { status: 201 });
	} catch (err) {
		if (err instanceof UnknownDataset) return json({ message: err.message }, { status: 404 });
		return writeFailure(err);
	}
};
