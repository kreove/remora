/**
 * GET  /api/zfs/pool-create   admins only: the disks TrueNAS says are free (name, size, type, model; no serial numbers) and the pool names that are taken.
 * POST /api/zfs/pool-create   {"name", "type", "groups": [[disk names]], "confirm", "acceptNoRedundancy"}   admins only
 *
 * Creates a pool from data groups of one layout: **it erases the disks**. The disks and names are read fresh from TrueNAS and every rule is checked
 * again here (see server/pool-create.ts); the person must type the pool's name. Answers with the job id.
 */
import { error, json } from '@sveltejs/kit';
import { requireAdmin, requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { checkInput, createPool, parsePoolCreateInput } from '#lib/server/pool-create.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const { hub } = await getServices();
	try {
		const { free, taken } = await hub.poolCreateState();
		return json({ disks: free.disks, left_out: free.left_out, taken }, { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		error(503, (err as Error).message);
	}
};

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
		const input = parsePoolCreateInput(body);
		const { free, taken } = await hub.poolCreateState();
		const check = checkInput(input, free, taken);
		if (check.blocked) return json({ message: `Not done: ${check.blocked}` }, { status: 409 });
		const run = await createPool(writer, actor, input);
		return json({ jobId: run.jobId ?? null }, { status: 202 });
	} catch (err) {
		return writeFailure(err);
	}
};
