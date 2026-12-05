/**
 * GET  /api/files/acl?path=/minivault/media/a.txt   one item's access control list, as TrueNAS has it (admins only)
 * POST /api/files/acl {"path", "acltype", "entries", "flags"?, "recursive"?}   replace the item's ACL through TrueNAS
 *
 * The POST runs as a TrueNAS job: the answer is the job id, and the job tray and the audit log follow it to its end.
 * The ACL type is never changed, an ACL is never stripped, and the owner and group are not touched here.
 */
import { json } from '@sveltejs/kit';
import { requireAdmin, requireWriteAccess } from '#lib/server/auth/require.ts';
import { checkForType, parseAclInput, setAcl } from '#lib/server/file-acl.ts';
import { blockedReason } from '#lib/server/file-permissions.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getHub, getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import { normalizePath, PathError } from '#lib/files.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };
const gone = 'That path does not exist (it may have just been moved or deleted).';

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const hub = await getHub();
	try {
		const path = normalizePath(event.url.searchParams.get('path') ?? '');
		const blocked = blockedReason(path);
		if (blocked) return json({ path, blocked }, { headers: NO_STORE });
		const info = await hub.pathInfo(path);
		if (info.type !== 'FILE' && info.type !== 'DIRECTORY') {
			return json({ path, type: info.type, blocked: info.type === 'SYMLINK' ? 'This is a shortcut. Remora does not follow those; change the thing it points to.' : 'Only files and folders have an ACL here.' }, { headers: NO_STORE });
		}
		const acl = await hub.aclInfo(path);
		const off = acl.acltype === 'DISABLED' ? 'ACLs are turned off on this dataset (its ACL type is "off"); there is nothing to edit here. Use the permissions above.' : null;
		return json({ path, type: info.type, ...acl, blocked: off }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof PathError) return json({ message: err.message }, { status: 400 });
		if (err instanceof UnknownDataset) return json({ message: err.message }, { status: 404 });
		const message = (err as Error).message;
		return json({ message: /ENOENT/.test(message) ? gone : message }, { status: /ENOENT/.test(message) ? 404 : 503 });
	}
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
		const input = parseAclInput(body);
		// Look at the item itself first: TrueNAS is asked for its type and its ACL type, not trusted to refuse.
		const info = await hub.pathInfo(input.path);
		checkForType(input, info.type);
		const current = await hub.aclInfo(input.path);
		if (current.acltype === 'DISABLED') return json({ message: 'ACLs are turned off on this dataset; there is nothing to edit here.' }, { status: 409 });
		if (current.acltype !== input.acltype) {
			return json({ message: `This item has ${current.acltype === 'NFS4' ? 'an NFSv4' : 'a POSIX'} ACL; Remora does not convert between types.` }, { status: 409 });
		}
		const run = await setAcl(writer, actor, input);
		return json({ jobId: run.jobId ?? null }, { status: 202 });
	} catch (err) {
		if (err instanceof PathError) return json({ message: err.message }, { status: 400 });
		if (err instanceof UnknownDataset) return json({ message: err.message }, { status: 404 });
		if (err instanceof Error && /ENOENT/.test(err.message)) return json({ message: gone }, { status: 404 });
		return writeFailure(err);
	}
};
