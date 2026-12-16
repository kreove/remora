/**
 * Delete a virtual machine (user's request 2026-12-17: "Add a way to delete VMs from Remora"). `POST /api/vms/delete {id, confirm, deleteVolumes}`, one VM per call.
 *
 * Sent: `vm.delete [id, {zvols: false, force: false}]` and nothing else. **Never `force`** (it would stop a running VM and ignore volume failures) and **never `zvols: true`**
 * (TrueNAS would destroy every volume without Remora's checks). Disk volumes go only when asked, one at a time, through the checked volume delete (`zvolBlocked`/`runZvol`:
 * `pool.dataset.delete` with `recursive: false, force: false`, only a volume with no snapshot, no datasets below and no iSCSI extent or NVMe-oF namespace), after the VM
 * is gone, on a fresh read. A volume that fails its check stays, with the reason. Files (CD-ROM images, raw disk files) and PCI/USB devices are never touched.
 * Rules: a STOPPED VM only (a running, suspended or errored one is dealt with in TrueNAS), the VM's name typed, and, when volumes are to go, every one of them
 * checked up front so the VM is not deleted and then found to hold a volume that cannot go. Role `VM_WRITE` also allows clone, suspend, resume and more: the allowlist
 * and this file are the line.
 */
import { asObject } from './user-writes.ts';
import { InputError } from './shares.ts';
import { toEditDevice, type RawDevice } from './vm-edit.ts';
import { runZvol, zvolBlocked, type ZvolContext } from './zvol-writes.ts';
import type { ZvolUsage } from '../zvol.ts';
import type { DatasetDetail } from '../datasets.ts';
import type { VmRow } from '../vms.ts';
import type { Actor, Writer } from './writer.ts';

export interface VmDeleteInput {
	id: number;
	/** The VM's name, typed again. */
	confirm: string;
	/** Also delete the VM's disk volumes (each only if it passes the volume checks). */
	deleteVolumes: boolean;
}

export function parseVmDeleteInput(raw: unknown): VmDeleteInput {
	const body = asObject(raw, ['id', 'confirm', 'deleteVolumes']);
	if (typeof body.id !== 'number' || !Number.isSafeInteger(body.id) || body.id < 0) throw new InputError('Pick a virtual machine.');
	if (body.confirm !== undefined && typeof body.confirm !== 'string') throw new InputError('The confirmation must be text.');
	if (body.deleteVolumes !== undefined && typeof body.deleteVolumes !== 'boolean') throw new InputError('Deleting the volumes must be on or off.');
	return { id: body.id, confirm: typeof body.confirm === 'string' ? body.confirm.trim() : '', deleteVolumes: body.deleteVolumes === true };
}

/** One of the VM's disks that is a ZFS volume, with what is needed to judge whether it may go. */
export interface VmVolume {
	name: string;
	detail: DatasetDetail | null;
	usage: ZvolUsage;
}

export interface VmDeleteContext {
	vms: readonly VmRow[] | null;
	/** The VM's devices; null when they could not be read. */
	devices: RawDevice[] | null;
	/** The volumes of its disks (only read when volumes are to be deleted). */
	volumes: VmVolume[];
	/** Re-reads one volume after the VM is gone (the checked delete runs on that). */
	readVolume?: (name: string) => Promise<ZvolContext>;
}

/** The names of the ZFS volumes behind a VM's disks. */
export function vmVolumeNames(devices: readonly RawDevice[], vmId: number): string[] {
	const out: string[] = [];
	for (const d of devices) {
		if (d.vm !== vmId || d.attributes.dtype !== 'DISK') continue;
		const z = toEditDevice(d).zvol;
		if (z && !out.includes(z)) out.push(z);
	}
	return out;
}

/** Why the VM can't be deleted (null: it can). */
export function vmDeleteBlocked(input: VmDeleteInput, ctx: VmDeleteContext): string | null {
	if (ctx.vms === null) return 'The virtual machines could not be read, so Remora cannot tell what state this one is in.';
	const vm = ctx.vms.find((x) => x.id === input.id);
	if (!vm) return 'That virtual machine is gone. Reload the list.';
	if (input.confirm !== vm.name) return `Type the VM's name, ${vm.name}, to confirm.`;
	if (vm.state !== 'STOPPED') return vm.state === 'RUNNING' ? 'It is running. Shut it down or power it off first.' : `It is ${vm.state.toLowerCase()}, not stopped. Deal with it in TrueNAS.`;
	if (ctx.devices === null) return 'The devices could not be read, so Remora cannot tell what the VM holds.';
	if (input.deleteVolumes) {
		for (const v of ctx.volumes) {
			const z = v.detail;
			if (!z) return `${v.name} does not exist, so it cannot be deleted with the VM. Delete the VM without its volumes.`;
			// The VM itself holds the volume as an attachment until it is gone, so only the other users count here.
			if (z.snapshots > 0) return `${v.name} has ${z.snapshots} snapshot${z.snapshots === 1 ? '' : 's'}: delete those first, or delete the VM without its volumes.`;
			if (z.children > 0) return `${v.name} has datasets below it: delete the VM without its volumes.`;
			if (v.usage.usedBy.length) return `${v.name} is also used by ${v.usage.usedBy.join('; ')}: delete the VM without its volumes.`;
			if (v.usage.unknown.length) return `Could not check whether ${v.usage.unknown.join(' or ')} uses ${v.name}, so the VM is not deleted with its volumes.`;
		}
	}
	return null;
}

export interface VmDeleteResult {
	done: 'vm-delete';
	/** What happened to each volume asked for. */
	volumes: Array<{ name: string; deleted: boolean; reason?: string }>;
}

/** The delete, in exactly this shape, then the volumes one at a time. */
export async function runVmDelete(writer: Writer, actor: Actor, input: VmDeleteInput, vm: Pick<VmRow, 'id' | 'name'>, volumes: readonly string[], readVolume: (name: string) => Promise<ZvolContext>): Promise<VmDeleteResult> {
	const asked = input.deleteVolumes ? volumes : [];
	await writer.run(actor, 'vm.delete', [vm.id, { zvols: false, force: false }], `delete virtual machine ${vm.name}${asked.length ? ` (its ${asked.length} volume${asked.length === 1 ? '' : 's'} are deleted separately)` : ' (its volumes are kept)'}`);
	const out: VmDeleteResult['volumes'] = [];
	for (const name of asked) {
		try {
			const zctx = await readVolume(name);
			const blocked = zvolBlocked({ action: 'zvol-delete', name }, zctx);
			if (blocked) {
				out.push({ name, deleted: false, reason: blocked });
				continue;
			}
			await runZvol(writer, actor, { action: 'zvol-delete', name }, zctx);
			out.push({ name, deleted: true });
		} catch (err) {
			out.push({ name, deleted: false, reason: (err as Error).message });
		}
	}
	return { done: 'vm-delete', volumes: out };
}
