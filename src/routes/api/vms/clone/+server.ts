/**
 * POST /api/vms/clone {"id", "name"}   admins only
 * Makes a copy of one stopped virtual machine under a new name, see server/vm-clone.ts.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { parseVmCloneInput, runVmClone, vmCloneBlocked } from '#lib/server/vm-clone.ts';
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
		const input = parseVmCloneInput(body);
		const read = await hub.vms();
		const blocked = vmCloneBlocked(input, read.vms);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		const vm = read.vms!.find((x) => x.id === input.id)!;
		const made = await runVmClone(writer, actor, input, vm);
		if (!made) return json({ message: 'TrueNAS answered that the copy was not made. Look at the virtual machines in TrueNAS.' }, { status: 502, headers: NO_STORE });
		hub.datasetsChangedByWrite();
		return json({ done: 'vm-clone', name: input.name }, { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
