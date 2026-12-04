/**
 * POST /api/files/permissions {"path", "mode"?, "user"?, "group"?, "recursive"?}
 * Changes one item's Unix permissions and/or owner through TrueNAS (admins only). It runs as a TrueNAS job:
 * the answer is the job id, and the job tray and the audit log follow it to its end.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { blockedByInfo, parsePermissionInput, setPermissions } from '#lib/server/file-permissions.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import { PathError } from '#lib/files.ts';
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
		const input = parsePermissionInput(body);
		// Look at the item itself first: TrueNAS is asked for its type and ACL, not trusted to refuse.
		const info = await hub.pathInfo(input.path);
		const blocked = blockedByInfo({ type: info.type, acl: info.acl });
		if (blocked) return json({ message: blocked }, { status: 409 });
		if (input.recursive && info.type !== 'DIRECTORY') throw new InputError('"Everything inside" only applies to a folder.');
		const run = await setPermissions(writer, actor, input);
		return json({ jobId: run.jobId ?? null }, { status: 202 });
	} catch (err) {
		if (err instanceof PathError) return json({ message: err.message }, { status: 400 });
		if (err instanceof UnknownDataset) return json({ message: err.message }, { status: 404 });
		if (err instanceof Error && /ENOENT/.test(err.message)) return json({ message: 'That path does not exist (it may have just been moved or deleted).' }, { status: 404 });
		return writeFailure(err);
	}
};
