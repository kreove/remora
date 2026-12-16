/**
 * POST /api/vms/delete {"id", "confirm", "deleteVolumes"?}   admins only
 * Deletes one stopped virtual machine and, when asked, its disk volumes (each checked), see server/vm-delete.ts. Remora's saved console password for the VM goes with it.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getConsolePasswords, getServices } from '#lib/server/instance.ts';
import { currentServerId } from '#lib/server/context.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { InputError } from '#lib/server/shares.ts';
import { toRawDevices } from '#lib/server/vm-edit.ts';
import { parseVmDeleteInput, runVmDelete, vmDeleteBlocked, vmVolumeNames, type VmVolume } from '#lib/server/vm-delete.ts';
import { zvolUsage, type ZvolContext } from '#lib/server/zvol-writes.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { DatasetDetail } from '#lib/datasets.ts';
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
		const input = parseVmDeleteInput(body);
		const detail = async (name: string): Promise<DatasetDetail | null> => {
			try {
				return await hub.datasetDetail(name);
			} catch (err) {
				if (err instanceof UnknownDataset) return null;
				throw err;
			}
		};
		const read = await hub.vms();
		const devices = await hub.vmDeviceRows(input.id).then(toRawDevices).catch(() => null);
		const names = devices ? vmVolumeNames(devices, input.id) : [];
		const volumes: VmVolume[] = [];
		if (input.deleteVolumes) for (const name of names) volumes.push({ name, detail: await detail(name), usage: await zvolUsage(name, hub) });
		const blocked = vmDeleteBlocked(input, { vms: read.vms, devices, volumes });
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		const vm = read.vms!.find((x) => x.id === input.id)!;
		const readVolume = async (name: string): Promise<ZvolContext> => ({ parent: null, target: await detail(name), usage: await zvolUsage(name, hub) });
		const result = await runVmDelete(writer, actor, input, vm, names, readVolume);
		// Remora's own saved console password for the machine is of no use any more.
		let passwordKept = false;
		const store = await getConsolePasswords();
		if (store && !store.problem && store.has(currentServerId(), vm.id)) {
			try {
				await store.remove(actor, currentServerId(), { id: vm.id, name: vm.name });
			} catch {
				passwordKept = true;
			}
		}
		if (result.volumes.some((v) => v.deleted)) hub.datasetsChangedByWrite();
		return json({ ...result, ...(passwordKept ? { passwordKept: true } : {}) }, { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
