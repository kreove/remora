/** POST /api/datasets/create {"parent", "name", "shareType", "comments", "quota", "compression", "atime", "recordsize", "sync", "copies", "exec", "acceptSyncOff"}   a new filesystem under an existing one (admins only). */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { createDataset, parseCreateDatasetInput } from '#lib/server/dataset-writes.ts';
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
		const input = parseCreateDatasetInput(body);
		const parent = await hub.datasetDetail(input.parent);
		if (parent.edit_blocked) return json({ message: `Can't create under ${input.parent}: ${parent.edit_blocked}` }, { status: 409 });
		await createDataset(writer, actor, input);
		hub.datasetsChangedByWrite();
		return json({ name: `${input.parent}/${input.name}` }, { status: 201 });
	} catch (err) {
		if (err instanceof UnknownDataset) return json({ message: err.message }, { status: 404 });
		return writeFailure(err);
	}
};
