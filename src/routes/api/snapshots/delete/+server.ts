/**
 * POST /api/snapshots/delete {"names": ["dataset@snap", ...]}   admins only
 * Deletes snapshots of one dataset, one at a time (each audited), stopping at the first
 * failure. Only snapshots in a freshly read list are deleted; others are refused.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getServices } from '#lib/server/instance.ts';
import { deleteSnapshot, parseDeleteSnapshotsInput } from '#lib/server/snapshot-writes.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const { hub, writer } = await getServices();
	const deleted: string[] = [];
	let dataset: string | null = null;
	try {
		let body: unknown;
		try {
			body = await event.request.json();
		} catch {
			throw new InputError('The request body must be JSON.');
		}
		const input = parseDeleteSnapshotsInput(body);
		dataset = input.dataset;
		const rows = (await hub.snapshots(input.dataset, { fresh: true })).snapshots;
		const current = new Set(rows.map((s) => s.name));
		const missing = input.names.filter((n) => !current.has(n));
		if (missing.length) return json({ message: `No longer there: ${missing.join(', ')}. Reload the list.`, deleted }, { status: 409 });
		// ZFS refuses to destroy a held snapshot: say so before anything is deleted, so a list is not half done.
		const held = rows.filter((s) => input.names.includes(s.name) && s.holds.length);
		if (held.length) return json({ message: `Held: ${held.map((s) => s.snapshotName).join(', ')}. Release the hold first, or leave ${held.length === 1 ? 'it' : 'those'} out.`, deleted }, { status: 409 });
		for (const name of input.names) {
			await deleteSnapshot(writer, actor, name);
			deleted.push(name);
		}
		return json({ deleted });
	} catch (err) {
		if (err instanceof UnknownDataset) return json({ message: err.message, deleted }, { status: 404 });
		const failure = writeFailure(err);
		const { message } = (await failure.json()) as { message: string };
		const prefix = deleted.length ? `Deleted ${deleted.length}, then stopped: ` : '';
		return json({ message: `${prefix}${message}`, deleted }, { status: failure.status });
	} finally {
		if (dataset && deleted.length) hub.snapshotsChangedBy([dataset]);
	}
};
