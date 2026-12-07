/**
 * POST /api/zfs/scrub-schedule {"pool", "schedule", "threshold", "description", "enabled"}   admins only
 * Creates a pool's scrub schedule, or changes the one it has (only the fields that differ are sent). The pool is looked up fresh
 * on TrueNAS; see scrub-schedule-writes.ts. Answers 201 for a new schedule and 200 for a change.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { parseScrubScheduleInput, planScrubSchedule, saveScrubSchedule } from '#lib/server/scrub-schedule-writes.ts';
import { InputError } from '#lib/server/shares.ts';
import { Blocked } from '#lib/server/user-writes.ts';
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
		const input = parseScrubScheduleInput(body);
		const plan = planScrubSchedule(input, await hub.scrubScheduleState(input.pool));
		await saveScrubSchedule(writer, actor, plan);
		return json({ pool: input.pool, changed: plan.changed }, { status: plan.method === 'pool.scrub.create' ? 201 : 200 });
	} catch (err) {
		if (err instanceof Blocked) return json({ message: `Not saved: ${err.message}` }, { status: 409 });
		return writeFailure(err);
	}
};
