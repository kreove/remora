/**
 * GET  /api/vms/edit?id=<vm id>   admins: what the edit dialog needs, read fresh (the VM's settings, its devices without any password or MAC address,
 *                                 the names in use, the host's limits, the attachments and display addresses TrueNAS offers)
 * POST /api/vms/edit {action: vm-update | device-update | device-move | device-add | device-remove, id, …}   admins only
 *
 * One change per request, checked again against a fresh read (see server/vm-edit.ts).
 */
import { json } from '@sveltejs/kit';
import { requireAdmin, requireWriteAccess } from '#lib/server/auth/require.ts';
import type { DatasetDetail } from '#lib/datasets.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { currentServerId } from '#lib/server/context.ts';
import { ConsolePasswordError, generateDisplayPassword } from '#lib/server/console-passwords.ts';
import { getConsolePasswords, getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { parseVmEditInput, runVmEdit, toEditState, toRawDevices, vmEditBlocked, wantsGeneratedPassword, withPassword, type VmEditContext } from '#lib/server/vm-edit.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import { zvolUsage, type ZvolContext } from '#lib/server/zvol-writes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const id = Number(event.url.searchParams.get('id'));
	if (!Number.isInteger(id) || id < 0) return json({ message: 'Which virtual machine?' }, { status: 400, headers: NO_STORE });
	const { hub } = await getServices();
	const [read, nics, binds, rows, passthrough] = await Promise.all([hub.vms(), hub.vmNicChoices().catch(() => null), hub.vmBindChoices().catch(() => null), hub.vmDeviceRows(id).catch(() => null), hub.vmPassthrough()]);
	const vm = read.vms?.find((v) => v.id === id);
	if (!vm) return json({ message: 'That virtual machine does not exist (any more).' }, { status: 404, headers: NO_STORE });
	if (rows === null) return json({ message: 'TrueNAS did not give the devices of this virtual machine.' }, { status: 502, headers: NO_STORE });
	const store = await getConsolePasswords();
	const consolePassword = !store || store.problem ? 'unavailable' : store.has(currentServerId(), id) ? 'saved' : 'none';
	return json(toEditState(vm, read.vms ?? [], toRawDevices(rows), read.host, nics, binds, consolePassword, passthrough), { headers: NO_STORE });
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
		let input = parseVmEditInput(body);
		const generate = wantsGeneratedPassword(input);
		const store = generate ? await getConsolePasswords() : null;
		if (generate && (!store || store.problem)) return json({ message: 'Not done: this Remora has no place to keep a password it chooses (set REMORA_CONSOLE_FILE or REMORA_SERVERS_FILE). Type one instead.' }, { status: 409, headers: NO_STORE });
		const detail = async (name: string): Promise<DatasetDetail | null> => {
			try {
				return await hub.datasetDetail(name);
			} catch (err) {
				if (err instanceof UnknownDataset) return null;
				throw err;
			}
		};
		const read = await hub.vms();
		const rows = input.action === 'vm-update' ? [] : await hub.vmDeviceRows(input.id).then(toRawDevices).catch(() => null);
		let volume: DatasetDetail | null = null;
		let volumeUsedBy: string[] = [];
		let volumeUnknown: string[] = [];
		if (input.action === 'device-remove' && input.deleteVolume !== null) {
			volume = await detail(input.deleteVolume);
			const usage = await zvolUsage(input.deleteVolume, hub);
			volumeUsedBy = usage.usedBy;
			volumeUnknown = usage.unknown;
		}
		const device = input.action === 'device-add' ? input.device : null;
		const ctx: VmEditContext = {
			vms: read.vms,
			host: read.host,
			devices: rows,
			nicChoices: (device && device.kind === 'NIC') || input.action === 'device-update' ? await hub.vmNicChoices().catch(() => null) : [],
			passthrough: device && (device.kind === 'PCI' || device.kind === 'USB') ? await hub.vmPassthrough() : null,
			bindChoices: (device && device.kind === 'DISPLAY') || input.action === 'device-update' ? await hub.vmBindChoices().catch(() => null) : [],
			parent: device?.kind === 'DISK' ? await detail(device.parent) : null,
			target: device?.kind === 'DISK' ? await detail(`${device.parent}/${device.name}`) : null,
			volume,
			volumeUsedBy,
			volumeUnknown
		};
		const blocked = vmEditBlocked(input, ctx);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		// A password Remora chose is kept first, so it can never be lost between TrueNAS taking it and Remora writing it down; if TrueNAS then refuses, the old state comes back.
		const server = currentServerId();
		const vmRow = read.vms?.find((v) => v.id === input.id);
		let undo: (() => Promise<void>) | null = null;
		if (generate && store && vmRow) {
			const password = generateDisplayPassword();
			const previous = store.secret(server, vmRow.id);
			await store.save(actor, server, { id: vmRow.id, name: vmRow.name }, password);
			undo = async () => {
				if (previous) await store.save(actor, server, { id: vmRow.id, name: vmRow.name }, previous);
				else await store.remove(actor, server, { id: vmRow.id, name: vmRow.name });
			};
			input = withPassword(input, password);
		}
		const readVolume = async (name: string): Promise<ZvolContext> => ({ parent: null, target: await detail(name), usage: await zvolUsage(name, hub) });
		let result;
		try {
			result = await runVmEdit(writer, actor, input, { ...ctx, readVolume });
		} catch (err) {
			await undo?.().catch(() => {});
			throw err;
		}
		if (device?.kind === 'DISK' || result.volume?.deleted) hub.datasetsChangedByWrite();
		return json({ ...result, ...(generate ? { passwordChosen: true } : {}) }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof ConsolePasswordError) return json({ message: err.message }, { status: 409, headers: NO_STORE });
		return writeFailure(err);
	}
};
