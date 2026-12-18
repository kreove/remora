/**
 * POST /api/vms/console {"id": <vm id>, "useSaved"?: boolean, "preview"?: boolean}   admins only
 * (`preview: true` marks a short watch-only session the Virtual machines page uses to take one picture of the screen; it is audited as such)
 * Opens a console session to a running VM's VNC display and returns its id: `{session, vm, host, port}`. The target is read from TrueNAS here (the
 * display device of that VM), never from the browser; see server/vm-console.ts for the limits. The browser then reads `…/<session>/stream`, writes to
 * `…/<session>/send` and ends it with `…/<session>/close`.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { AuditUnavailable } from '#lib/server/audit.ts';
import { currentServerId } from '#lib/server/context.ts';
import { connectionTarget, getConsolePasswords, getConsoles, getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { ConsoleError } from '#lib/server/vm-console.ts';
import { asObject } from '#lib/server/user-writes.ts';
import { consoleTarget } from '#lib/vm-console.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const noStore = { 'cache-control': 'no-store' };

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const { hub } = await getServices();
	try {
		let body: unknown;
		try {
			body = await event.request.json();
		} catch {
			throw new InputError('The request body must be JSON.');
		}
		const raw = asObject(body, ['id', 'useSaved', 'preview']);
		const id = raw.id;
		if (typeof id !== 'number' || !Number.isInteger(id) || id < 0) throw new InputError('Which virtual machine?');
		if (raw.useSaved !== undefined && typeof raw.useSaved !== 'boolean') throw new InputError('useSaved must be true or false.');
		if (raw.preview !== undefined && typeof raw.preview !== 'boolean') throw new InputError('preview must be true or false.');
		const read = await hub.vms();
		const vm = read.vms?.find((x) => x.id === id);
		if (!vm) return json({ message: 'Not done: that virtual machine does not exist (any more).' }, { status: 409, headers: noStore });
		const serverId = currentServerId();
		const target = await connectionTarget(serverId);
		// Which display: the first VNC one (a VM may have a SPICE and a VNC display).
		const displays = await hub.vmDisplays(id);
		const display = displays.find((d) => d.type === 'VNC') ?? displays[0] ?? null;
		const planned = consoleTarget(vm, display, target?.host ?? '');
		if ('problem' in planned) return json({ message: `Not done: ${planned.problem}` }, { status: 409, headers: noStore });
		const passwords = await getConsolePasswords();
		// A saved password is used unless the page says otherwise (after the person chose to type the current one).
		const password = raw.useSaved === false ? null : (passwords?.secret(serverId, id) ?? null);
		const info = await getConsoles().open({ server: serverId, actor, vmId: id, vmName: vm.name, host: planned.host, port: planned.port, password, preview: raw.preview === true });
		return json({ session: info.id, vm: vm.name, savedPasswordUsed: info.savedPassword, canSavePassword: !!passwords && !passwords.problem }, { headers: noStore });
	} catch (err) {
		if (err instanceof ConsoleError) return json({ message: `Not done: ${err.message}`, ...(err.code ? { code: err.code } : {}) }, { status: err.status, headers: noStore });
		if (err instanceof AuditUnavailable) return json({ message: err.message }, { status: 503, headers: noStore });
		return writeFailure(err);
	}
};
