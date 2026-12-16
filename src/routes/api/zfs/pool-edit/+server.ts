/**
 * POST /api/zfs/pool-edit   {"pool", "action", …}   admins only
 *
 * Changes an existing pool: add a data group, a log, cache or spare device, remove a log, cache or spare device, replace a disk, take one offline or
 * online, attach a disk to a mirror or detach one, switch automatic TRIM. Several of these **erase the disks they use** or can't be taken back. The pool and
 * the free disks are read fresh from TrueNAS and every rule is checked again here (lib/pool-edit.ts, server/pool-edit.ts); the person must type the pool's
 * name for the actions that need it. Answers with the job id for a job, or `null`. (The free disks for the form come from GET /api/zfs/pool-create.)
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { editPool, parsePoolEditInput } from '#lib/server/pool-edit.ts';
import { editBlocked } from '#lib/pool-edit.ts';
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
		const input = parsePoolEditInput(body);
		const state = await hub.poolEditState(input.pool);
		if (!state) return json({ message: `Not done: TrueNAS has no pool named ${input.pool}.` }, { status: 409 });
		const blocked = editBlocked(input, state.pool, state.free.disks);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		let diskKey: string | undefined;
		if (input.action === 'replace') {
			diskKey = (await hub.diskIdentifier(input.disk ?? '')) ?? undefined;
			if (!diskKey) return json({ message: `Not done: TrueNAS does not know the disk ${input.disk}.` }, { status: 409 });
		}
		const run = await editPool(writer, actor, input, state.id, state.pool, diskKey);
		return json({ jobId: run.jobId }, { status: run.jobId === null ? 200 : 202 });
	} catch (err) {
		return writeFailure(err);
	}
};
