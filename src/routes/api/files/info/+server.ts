/**
 * GET /api/files/info?path=/minivault/media/a.txt   owner, mode and ACL of one item, as TrueNAS sees it, and whether
 * its permissions can be changed from here (admins only). Read fresh from TrueNAS, not from the mount.
 */
import { error, json } from '@sveltejs/kit';
import { requireAdmin } from '#lib/server/auth/require.ts';
import { blockedByInfo, blockedReason } from '#lib/server/file-permissions.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getHub } from '#lib/server/instance.ts';
import { normalizePath, PathError } from '#lib/files.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const hub = await getHub();
	try {
		const path = normalizePath(event.url.searchParams.get('path') ?? '');
		const pathBlocked = blockedReason(path);
		// Pools and the root are described without asking TrueNAS about them.
		if (pathBlocked) return json({ path, blocked: pathBlocked }, { headers: { 'cache-control': 'no-store' } });
		const info = await hub.pathInfo(path);
		return json(
			{ path, ...info, mode: info.mode.toString(8).padStart(3, '0').slice(-3), blocked: blockedByInfo({ type: info.type, acl: info.acl }) },
			{ headers: { 'cache-control': 'no-store' } }
		);
	} catch (err) {
		if (err instanceof PathError) error(400, err.message);
		if (err instanceof UnknownDataset) error(404, err.message);
		const message = (err as Error).message;
		error(/ENOENT/.test(message) ? 404 : 503, /ENOENT/.test(message) ? 'That path does not exist (it may have just been moved or deleted).' : message);
	}
};
