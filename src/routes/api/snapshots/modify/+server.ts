/**
 * POST /api/snapshots/modify {"action": "snapshot-hold" | "snapshot-release" | "snapshot-rename", "name": "dataset@snap", "newName"?}   admins only
 * One change per call, checked again against a freshly read list (server/snapshot-keep-writes.ts): a hold stops a snapshot from being deleted, a release
 * only removes the hold TrueNAS places itself, a rename is refused for a snapshot a periodic task made or something else holds. Never recursive.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { datasetOf, keepBlocked, parseKeepInput, runKeep } from '#lib/server/snapshot-keep-writes.ts';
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
		const input = parseKeepInput(body);
		const dataset = datasetOf(input.name);
		const { snapshots } = await hub.snapshots(dataset, { fresh: true });
		const blocked = keepBlocked(input, snapshots);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		await runKeep(writer, actor, input);
		hub.snapshotsChangedBy([dataset]);
		return json({ done: input.action });
	} catch (err) {
		if (err instanceof UnknownDataset) return json({ message: err.message }, { status: 404 });
		return writeFailure(err);
	}
};
