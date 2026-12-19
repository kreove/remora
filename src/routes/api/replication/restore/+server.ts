/**
 * POST /api/replication/restore {"id", "name", "targetDataset", "runNow"}   admins only
 * Restores from a push replication task: TrueNAS makes a pull task (same SSH connection) that copies the pushed data back into a NEW dataset on this server, and Remora
 * can start it once. Never into a dataset that exists. See server/replication-restore.ts.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getServices } from '#lib/server/instance.ts';
import { parseRestoreInput, replicationRestoreBlocked, runReplicationRestore } from '#lib/server/replication-restore.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import { parentOf, targetNameProblem } from '#lib/replicate.ts';
import type { RestoreTargetFacts } from '#lib/replication-restore.ts';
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
		const input = parseRestoreInput(body);
		const tasks = (await hub.replication()).tasks;

		// The target is read fresh, and only when its name is possible at all (a bad name is refused before any dataset is asked about).
		let facts: RestoreTargetFacts | null = null;
		if (!targetNameProblem(input.targetDataset)) {
			const look = async (n: string) => {
				try {
					return await hub.datasetDetail(n);
				} catch (err) {
					if (err instanceof UnknownDataset) return null;
					throw err;
				}
			};
			const [target, parent] = await Promise.all([look(input.targetDataset), look(parentOf(input.targetDataset))]);
			facts = { targetExists: target !== null, parentUsable: parent !== null && parent.type === 'FILESYSTEM' && !parent.locked && !parent.edit_blocked };
		}

		const blocked = replicationRestoreBlocked(input, tasks, facts);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		const task = tasks!.find((t) => t.id === input.id)!;
		const result = await runReplicationRestore(writer, actor, task, input);
		return json(result, { status: 201, headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
