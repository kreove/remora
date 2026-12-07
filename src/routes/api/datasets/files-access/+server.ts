/**
 * GET /api/datasets/files-access?name=minivault/media   admins only
 * Whether the dataset is visible on the Files page (mounted in the pod), whether it has an NFS export of
 * its own, and what is missing. Reads only.
 */
import { error, json } from '@sveltejs/kit';
import { requireAdmin } from '#lib/server/auth/require.ts';
import { describeAccess, parseExportHosts } from '#lib/server/files-access.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getExportSettings, getFiles, getHub, getSettings, primaryOnly } from '#lib/server/instance.ts';
import { coverage } from '#lib/writable.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const other = primaryOnly();
	if (other) error(404, other);
	const name = event.url.searchParams.get('name')?.trim();
	if (!name) error(400, 'name is required');
	const hub = await getHub();
	try {
		const detail = await hub.datasetDetail(name);
		const files = await getFiles();
		const settings = getExportSettings();
		let hosts: string[] = [];
		try {
			hosts = parseExportHosts(settings.hosts);
		} catch {
			// a bad setting means no exports can be made; the page shows "not set up"
		}
		const mounted = files ? ((await files.store.isMountPoint(`/${name}`)) ?? false) : false;
		const access = describeAccess({ detail, filesConfigured: files !== null, mounted, shares: hub.snapshot().nfsShares, hosts });
		const writableList = await getSettings();
		if (writableList) {
			const cover = coverage(writableList.writable, name);
			const ready = files && !access.blocked ? await files.store.accessStatus(`/${name}`).catch(() => null) : null;
			access.writable = { configured: true, problem: writableList.problem, rule: cover.rule, direct: cover.direct, ready };
		}
		return json(access, { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		if (err instanceof UnknownDataset) error(404, err.message);
		error(503, (err as Error).message);
	}
};
