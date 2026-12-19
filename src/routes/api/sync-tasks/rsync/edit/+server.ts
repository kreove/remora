/**
 * POST /api/sync-tasks/rsync/edit {"id", ...only the fields to change: "desc", "schedule", "flags", "acceptDeletes"}   admins only
 * Changes an rsync task's description, schedule or options. Checked against a freshly read list; refused while the task runs. Never the folder, the account, the other end, the
 * connection or the direction (see server/rsync-writes.ts).
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { parseRsyncEditInput, rsyncEditBlocked, runRsyncEdit } from '#lib/server/rsync-writes.ts';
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
		const input = parseRsyncEditInput(body);
		const tasks = (await hub.syncTasks()).rsync;
		const blocked = rsyncEditBlocked(input, tasks);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: { 'cache-control': 'no-store' } });
		const task = tasks!.find((t) => t.id === input.id)!;
		const changed = await runRsyncEdit(writer, actor, input, task);
		return json({ done: 'rsync-edit', changed }, { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		return writeFailure(err);
	}
};
