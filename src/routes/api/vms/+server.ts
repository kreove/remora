/**
 * POST /api/vms {"action": "vm-start" | "vm-stop" | "vm-restart" | "vm-poweroff", "id", "confirm"?}   admins only
 * Starts, gracefully stops, restarts or powers off one virtual machine, checked against a freshly read list (see server/vm-writes.ts).
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { parseVmActionInput, runVmAction, vmActionBlocked } from '#lib/server/vm-writes.ts';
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
		const input = parseVmActionInput(body);
		const read = await hub.vms();
		const blocked = vmActionBlocked(input, read.vms, read.host);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: { 'cache-control': 'no-store' } });
		const vm = read.vms!.find((x) => x.id === input.id)!;
		const jobId = await runVmAction(writer, actor, input, vm);
		return json({ done: input.action, jobId }, { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		return writeFailure(err);
	}
};
