/**
 * POST /api/replication/edit {"id", ...only the fields to change}   admins only
 * Changes a replication task: its name, trigger and schedule, retention, read-only, compression, speed limit, retries or hold of pending snapshots. Checked against a
 * freshly read list; refused while the task runs (see replication-edit.ts for what is never changed).
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { parseReplicationEditInput, replicationEditBlocked, runReplicationEdit } from '#lib/server/replication-edit.ts';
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
		const input = parseReplicationEditInput(body);
		const tasks = (await hub.replication()).tasks;
		const blocked = replicationEditBlocked(input, tasks);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		const task = tasks!.find((t) => t.id === input.id)!;
		const changed = await runReplicationEdit(writer, actor, input, task);
		return json({ done: 'replication-edit', changed }, { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		return writeFailure(err);
	}
};
