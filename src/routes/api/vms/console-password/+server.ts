/**
 * POST /api/vms/console-password {action: "save" | "remove", id, password?}   admins only
 * Saves, or removes, the VNC password Remora uses to open this VM's console without asking (see server/console-passwords.ts). The password is
 * write-only: it is never returned, and the answer only says whether one is saved. TrueNAS is not asked: this is Remora's own setting.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { ConsolePasswordError } from '#lib/server/console-passwords.ts';
import { currentServerId } from '#lib/server/context.ts';
import { getConsolePasswords, getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { asObject } from '#lib/server/user-writes.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const noStore = { 'cache-control': 'no-store' };

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	try {
		let body: unknown;
		try {
			body = await event.request.json();
		} catch {
			throw new InputError('The request body must be JSON.');
		}
		const raw = asObject(body, ['action', 'id', 'password']);
		if (raw.action !== 'save' && raw.action !== 'remove') throw new InputError('Pick save or remove.');
		const id = raw.id;
		if (typeof id !== 'number' || !Number.isInteger(id) || id < 0) throw new InputError('Which virtual machine?');
		if (raw.action === 'remove' && raw.password !== undefined) throw new InputError('Not accepted here: password.');
		if (raw.action === 'save' && typeof raw.password !== 'string') throw new InputError('Type the password.');
		const store = await getConsolePasswords();
		if (!store) return json({ message: 'Not done: there is no place on this Remora to keep console passwords (set REMORA_CONSOLE_FILE, or REMORA_SERVERS_FILE).' }, { status: 409, headers: noStore });
		const { hub } = await getServices();
		const vm = (await hub.vms()).vms?.find((x) => x.id === id);
		if (!vm) return json({ message: 'Not done: that virtual machine does not exist (any more).' }, { status: 409, headers: noStore });
		const server = currentServerId();
		if (raw.action === 'save') await store.save(actor, server, { id, name: vm.name }, raw.password as string);
		else await store.remove(actor, server, { id, name: vm.name });
		return json({ saved: store.has(server, id) }, { headers: noStore });
	} catch (err) {
		if (err instanceof ConsolePasswordError) return json({ message: err.message.startsWith('Not changed') ? err.message : `Not done: ${err.message}` }, { status: 409, headers: noStore });
		return writeFailure(err);
	}
};
