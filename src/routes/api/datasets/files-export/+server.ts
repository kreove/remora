/**
 * POST /api/datasets/files-export {"name": "minivault/media"}   admins only
 * Creates a read-only NFS export of one dataset's own path for the cluster nodes (REMORA_FILES_EXPORT_HOSTS),
 * so the Deployment can mount it for the Files page. Refused when the dataset is blocked, already has a share
 * for that path, or no hosts are set. The Deployment's volume is not something Remora can add.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { accessBlocked, createReadOnlyExport, findExport, parseExportHosts, parseExportRequest } from '#lib/server/files-access.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getExportSettings, getServices, primaryOnly } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const other = primaryOnly();
	if (other) return json({ message: `Not exported: ${other}` }, { status: 404 });
	const { hub, writer } = await getServices();
	try {
		let body: unknown;
		try {
			body = await event.request.json();
		} catch {
			throw new InputError('The request body must be JSON.');
		}
		const { name } = parseExportRequest(body);
		const hosts = parseExportHosts(getExportSettings().hosts);
		if (hosts.length === 0) return json({ message: 'Not exported: no hosts are set for new exports (REMORA_FILES_EXPORT_HOSTS).' }, { status: 409 });
		const detail = await hub.datasetDetail(name);
		const blocked = accessBlocked(detail);
		if (blocked) return json({ message: `Not exported: ${blocked}` }, { status: 409 });
		await hub.refreshShares();
		const existing = findExport(hub.snapshot().nfsShares, `/mnt/${name}`);
		if (existing) return json({ message: `Not exported: NFS share ${existing.id} already exports /mnt/${name}.` }, { status: 409 });
		const { result } = await createReadOnlyExport(writer, actor, name, hosts);
		await hub.refreshShares();
		return json({ share: (result as { id?: unknown } | null)?.id ?? null, hosts }, { status: 201 });
	} catch (err) {
		if (err instanceof UnknownDataset) return json({ message: err.message }, { status: 404 });
		return writeFailure(err);
	}
};
