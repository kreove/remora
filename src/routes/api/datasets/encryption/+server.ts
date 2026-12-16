/**
 * POST /api/datasets/encryption {"action": "dataset-lock", "name", "confirm"}
 *                               {"action": "dataset-unlock", "name", "passphrase"}   locks or unlocks one encrypted dataset (admins only).
 * Only a passphrase encryption root; a lock only when nothing uses it (checks in server/encryption-writes.ts). The passphrase is sent once,
 * never stored, logged, audited or returned; answers are never cached.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { waitForJob } from '#lib/server/certificate-writes.ts';
import { datasetUses } from '#lib/server/dataset-move-writes.ts';
import { encryptionBlocked, parseEncryptionInput, runEncryption } from '#lib/server/encryption-writes.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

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
		const input = parseEncryptionInput(body);
		const target = await hub.datasetDetail(input.name).catch((err) => {
			if (err instanceof UnknownDataset) return null;
			throw err;
		});
		const uses = input.action === 'dataset-lock' ? await datasetUses(input.name, hub) : { usedBy: [], unknown: [] };
		const blocked = encryptionBlocked(input, { target, uses });
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		const client = writer.client;
		if (!client) throw new InputError('There is no write connection to this server.');
		await runEncryption(writer, actor, input, (id, ms) => waitForJob(client, id, ms));
		hub.datasetsChangedByWrite();
		return json({ done: input.action }, { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
