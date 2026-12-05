/** GET /api/files?path=/minivault/media   the entries of one folder (admins only). */
import { json } from '@sveltejs/kit';
import { requireAdmin } from '#lib/server/auth/require.ts';
import { fileFailure, filesOr503 } from '#lib/server/file-routes.ts';
import { folderNotice } from '#lib/server/files-access.ts';
import { getHub } from '#lib/server/instance.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const ops = await filesOr503();
	const path = event.url.searchParams.get('path') ?? '/';
	try {
		const listing = await ops.store.list(path);
		const notice = await folderNotice({
			path: listing.path,
			entries: listing.entries.length,
			truncated: listing.truncated,
			isMount: () => ops.store.isMountPoint(listing.path),
			isDataset: async (name) => {
				try {
					await (await getHub()).datasetDetail(name);
					return true;
				} catch {
					return false; // not a dataset, or TrueNAS can't be asked: say nothing
				}
			}
		}).catch(() => null);
		const status = await ops.store.writeStatus(listing.path).catch(() => null);
		return json({ ...listing, ...(notice ? { notice } : {}), ...(status ? { writable: status.writable, readOnlyReason: status.reason } : {}) }, { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		return fileFailure(err);
	}
};
