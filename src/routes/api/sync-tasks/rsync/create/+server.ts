/**
 * POST /api/sync-tasks/rsync/create {"path", "user", "remoteHost", "remotePort", "connectionId", "remotePath", "direction", "desc", "schedule", "flags", "enabled", "acceptDeletes"?}   admins only
 * Makes one rsync task over SSH with an SSH connection that exists in TrueNAS (see server/rsync-writes.ts), after checking the folder, its dataset, the account and the connection
 * against fresh reads. A task that deletes files needs the tick.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { parseRsyncCreateInput, rsyncCreateBlocked, runRsyncCreate } from '#lib/server/rsync-writes.ts';
import { rsyncCreateFacts } from '#lib/server/rsync-state.ts';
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
		const input = parseRsyncCreateInput(body);
		const blocked = rsyncCreateBlocked(input, await rsyncCreateFacts(hub, input.path));
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: { 'cache-control': 'no-store' } });
		const id = await runRsyncCreate(writer, actor, input);
		return json({ done: 'rsync-create', id }, { status: 201, headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		return writeFailure(err);
	}
};
