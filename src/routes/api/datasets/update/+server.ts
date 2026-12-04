/** POST /api/datasets/update {"name", ...settings}   changes the settings named (admins only). */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { parseUpdateDatasetInput, updateDataset } from '#lib/server/dataset-writes.ts';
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
		const { name, changes } = parseUpdateDatasetInput(body);
		const before = await hub.datasetDetail(name);
		if (before.edit_blocked) return json({ message: before.edit_blocked }, { status: 409 });
		await updateDataset(writer, actor, name, changes);
		hub.datasetsChangedByWrite();
		return json({ dataset: await hub.datasetDetail(name) });
	} catch (err) {
		if (err instanceof UnknownDataset) return json({ message: err.message }, { status: 404 });
		return writeFailure(err);
	}
};
