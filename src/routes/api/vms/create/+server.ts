/**
 * GET  /api/vms/create   admins: what the create form needs (names in use, the host's limits, the bridges and interfaces a network card may attach to)
 * POST /api/vms/create   {name, vcpus, memoryMiB, …, disk?, nic?, cdrom?}   admins only
 *
 * Makes one virtual machine and the devices asked for (see server/vm-create.ts): checked again here against a fresh read, and nothing is undone if a device fails.
 */
import { json } from '@sveltejs/kit';
import { requireAdmin, requireWriteAccess } from '#lib/server/auth/require.ts';
import type { DatasetDetail } from '#lib/datasets.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { currentServerId } from '#lib/server/context.ts';
import { getConsolePasswords, getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { parseVmCreateInput, runVmCreate, VmCreateStepFailed, vmCreateBlocked } from '#lib/server/vm-create.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const { hub } = await getServices();
	const [read, nics, binds, store] = await Promise.all([hub.vms(), hub.vmNicChoices().catch(() => null), hub.vmBindChoices().catch(() => null), getConsolePasswords()]);
	return json({ names: (read.vms ?? []).map((v) => v.name), namesKnown: read.vms !== null, host: read.host, nics, binds, canKeepPasswords: !!store && !store.problem }, { headers: NO_STORE });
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
		const draft = parseVmCreateInput(body);
		const detail = async (name: string): Promise<DatasetDetail | null> => {
			try {
				return await hub.datasetDetail(name);
			} catch (err) {
				if (err instanceof UnknownDataset) return null;
				throw err;
			}
		};
		const read = await hub.vms();
		const store = draft.display ? await getConsolePasswords() : null;
		const keepable = !!store && !store.problem;
		const blocked = vmCreateBlocked(draft, {
			vms: read.vms,
			host: read.host,
			nicChoices: draft.nic ? await hub.vmNicChoices().catch(() => null) : [],
			parent: draft.disk ? await detail(draft.disk.parent) : null,
			target: draft.disk ? await detail(`${draft.disk.parent}/${draft.disk.name}`) : null,
			bindChoices: draft.display ? await hub.vmBindChoices().catch(() => null) : [],
			canKeepPasswords: keepable
		});
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		const made = await runVmCreate(writer, actor, draft, keepable ? { passwords: store, server: currentServerId() } : null);
		if (draft.disk) hub.datasetsChangedByWrite();
		return json({ done: 'vm-create', id: made.id, added: made.added }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof VmCreateStepFailed) return json({ message: err.message }, { status: 502, headers: NO_STORE });
		return writeFailure(err);
	}
};
