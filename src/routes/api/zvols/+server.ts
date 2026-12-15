/**
 * GET  /api/zvols?name=pool/volume   everyone signed in: which iSCSI extents and NVMe-oF namespaces use a volume (what a delete checks)
 * POST /api/zvols {"action": "zvol-create" | "zvol-grow" | "zvol-delete", …}   admins only
 *
 * One change per call, each checked again here against a fresh read (server/zvol-writes.ts) before a single call is sent. A volume is created,
 * made larger or deleted (unused, no snapshots, name typed): never made smaller, never forced.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import type { DatasetDetail } from '#lib/datasets.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import { parseZvolInput, runZvol, zvolBlocked, zvolUsage, type ZvolContext } from '#lib/server/zvol-writes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async ({ url }) => {
	const { hub } = await getServices();
	const name = url.searchParams.get('name') ?? '';
	if (!name.includes('/')) return json({ message: 'Give the volume name, pool/volume.' }, { status: 400 });
	return json({ usage: await zvolUsage(name, hub) }, { headers: NO_STORE });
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
		const input = parseZvolInput(body);
		const detail = async (name: string): Promise<DatasetDetail | null> => {
			try {
				return await hub.datasetDetail(name);
			} catch (err) {
				if (err instanceof UnknownDataset) return null;
				throw err;
			}
		};
		const ctx: ZvolContext =
			input.action === 'zvol-create'
				? { parent: await detail(input.parent), target: await detail(`${input.parent}/${input.name}`), usage: { usedBy: [], unknown: [] } }
				: { parent: null, target: await detail(input.name), usage: input.action === 'zvol-delete' ? await zvolUsage(input.name, hub) : { usedBy: [], unknown: [] } };
		const blocked = zvolBlocked(input, ctx);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		await runZvol(writer, actor, input, ctx);
		hub.datasetsChangedByWrite();
		return json({ done: input.action });
	} catch (err) {
		return writeFailure(err);
	}
};
