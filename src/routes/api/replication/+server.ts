/**
 * POST /api/replication {"action": "replication-run" | "replication-enable" | "replication-disable", "id"}   admins only
 * Runs a replication task now, or switches it on or off, checked against a freshly read list. Takes the task's id and nothing else.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { parseReplicationActionInput, replicationActionBlocked, runReplicationAction } from '#lib/server/replication-writes.ts';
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
		const input = parseReplicationActionInput(body);
		const tasks = (await hub.replication()).tasks;
		const blocked = replicationActionBlocked(input, tasks);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		const task = tasks!.find((t) => t.id === input.id)!;
		const jobId = await runReplicationAction(writer, actor, input, task);
		return json({ done: input.action, jobId }, { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		return writeFailure(err);
	}
};
