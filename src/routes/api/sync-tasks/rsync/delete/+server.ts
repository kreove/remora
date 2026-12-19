/**
 * POST /api/sync-tasks/rsync/delete {"id", "confirm"}   admins only
 * Deletes an rsync task (`rsynctask.delete [id]`): nothing it copied, on either side, and not the SSH connection. The task's name is typed; a running task is refused.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { parseRsyncDeleteInput, rsyncDeleteBlocked, runRsyncDelete } from '#lib/server/rsync-writes.ts';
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
		const input = parseRsyncDeleteInput(body);
		const tasks = (await hub.syncTasks()).rsync;
		const blocked = rsyncDeleteBlocked(input, tasks);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: { 'cache-control': 'no-store' } });
		await runRsyncDelete(writer, actor, tasks!.find((t) => t.id === input.id)!);
		return json({ done: 'rsync-delete' }, { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		return writeFailure(err);
	}
};
