/**
 * POST /api/replication/delete {"id", "confirm"}   admins only
 * Deletes one replication task (the task only: no snapshot, dataset or SSH connection is removed). The task's name is typed again; refused while it runs.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { parseReplicationDeleteInput, replicationDeleteBlocked, runReplicationDelete } from '#lib/server/replication-edit.ts';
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
		const input = parseReplicationDeleteInput(body);
		const tasks = (await hub.replication()).tasks;
		const blocked = replicationDeleteBlocked(input, tasks);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		const task = tasks!.find((t) => t.id === input.id)!;
		await runReplicationDelete(writer, actor, task);
		return json({ done: 'replication-delete' }, { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		return writeFailure(err);
	}
};
