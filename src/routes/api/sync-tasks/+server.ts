/**
 * POST /api/sync-tasks {"action": "sync-run" | "sync-enable" | "sync-disable", "kind": "cloud" | "rsync", "id", "acceptDeletes"?}   admins only
 * Runs a cloud sync or rsync task now, or switches it on or off, checked against a freshly read list (see server/sync-writes.ts).
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { parseSyncActionInput, runSyncAction, syncActionBlocked } from '#lib/server/sync-writes.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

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
		const input = parseSyncActionInput(body);
		const read = await hub.syncTasks();
		const tasks = input.kind === 'cloud' ? read.cloud : read.rsync;
		const blocked = syncActionBlocked(input, tasks);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		const task = tasks!.find((t) => t.id === input.id)!;
		const jobId = await runSyncAction(writer, actor, input, task);
		return json({ done: input.action, jobId }, { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
