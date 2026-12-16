/**
 * Creating a virtual machine. `POST /api/vms/create {…draft}`, admins. Sent, in this order and nothing else:
 *   `vm.create [{name, description, vcpus, cores, threads, memory (MiB), bootloader, enable_secure_boot, trusted_platform_module, cpu_mode, time, autostart, shutdown_timeout, ensure_display_device: true}]`
 *   then, for each device chosen, `vm.device.create [{vm, attributes}]`: a DISK with `create_zvol` (a new volume), a NIC attached to a bridge or interface TrueNAS offers, a CDROM with a path under /mnt.
 * **Never** CPU pinning, `command_line_args`, `bootloader_ovmf`, `arch_type`, `machine_type`, `uuid`, hyper-V options, `hide_from_msr`, PCI, USB or RAW devices, a display
 * password, `vm.update`, `vm.delete`, `vm.clone`. `VM_WRITE` and `VM_DEVICE_WRITE` allow all of those: the allowlist and this file are the line (a test asserts it).
 * A failure part way changes nothing back (`vm.delete` is not listed): the message says what exists and the rest is finished in TrueNAS.
 */
import { formatBytes } from '../format.ts';
import { zvolFitProblem } from '../zvol.ts';
import { VM_BOOTLOADERS, VM_CPU_MODES, VM_DISK_BUSES, VM_NIC_TYPES, VM_TIMES, describeDraft, draftProblems, type VmCreateDraft } from '../vm-create.ts';
import { isProtectedDataset, type DatasetDetail } from '../datasets.ts';
import type { VmHost, VmRow } from '../vms.ts';
import { datasetName } from './dataset-writes.ts';
import { editBlocked } from './datasets.ts';
import { InputError } from './shares.ts';
import { asObject } from './user-writes.ts';
import type { Actor, Writer } from './writer.ts';

const TOP = ['name', 'description', 'vcpus', 'cores', 'threads', 'memoryMiB', 'bootloader', 'secureBoot', 'tpm', 'cpuMode', 'time', 'autostart', 'shutdownTimeout', 'disk', 'nic', 'cdrom'] as const;

function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
	if (typeof v !== 'string' || !list.includes(v as T)) throw new InputError(`Pick ${what} from the list.`);
	return v as T;
}
function flag(v: unknown, what: string, fallback = false): boolean {
	if (v === undefined) return fallback;
	if (typeof v !== 'boolean') throw new InputError(`${what} must be on or off.`);
	return v;
}
function whole(v: unknown, what: string): number {
	if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new InputError(`${what} must be a whole number.`);
	return v;
}

/** The browser's JSON, with every key checked (nothing the list above does not name gets through). */
export function parseVmCreateInput(raw: unknown): VmCreateDraft {
	const body = asObject(raw, TOP);
	const text = (v: unknown, what: string) => {
		if (typeof v !== 'string') throw new InputError(`${what} must be text.`);
		return v.trim();
	};
	let disk: VmCreateDraft['disk'] = null;
	if (body.disk !== undefined && body.disk !== null) {
		const d = asObject(body.disk, ['parent', 'name', 'size', 'bus']);
		const parent = datasetName(d.parent, 'Parent');
		if (isProtectedDataset(parent)) throw new InputError('Remora leaves system datasets alone.');
		disk = { parent, name: text(d.name, 'The volume name'), size: whole(d.size, 'The disk size'), bus: oneOf(d.bus, VM_DISK_BUSES, 'the disk type') };
	}
	let nic: VmCreateDraft['nic'] = null;
	if (body.nic !== undefined && body.nic !== null) {
		const n = asObject(body.nic, ['attach', 'type']);
		nic = { attach: text(n.attach, 'The network attachment'), type: oneOf(n.type, VM_NIC_TYPES, 'the card type') };
	}
	let cdrom: VmCreateDraft['cdrom'] = null;
	if (body.cdrom !== undefined && body.cdrom !== null) {
		const c = asObject(body.cdrom, ['path']);
		cdrom = { path: text(c.path, 'The image path') };
	}
	const draft: VmCreateDraft = {
		name: text(body.name, 'The name'),
		description: body.description === undefined ? '' : text(body.description, 'The description'),
		vcpus: whole(body.vcpus, 'CPUs'),
		cores: whole(body.cores ?? 1, 'Cores'),
		threads: whole(body.threads ?? 1, 'Threads'),
		memoryMiB: whole(body.memoryMiB, 'Memory'),
		bootloader: oneOf(body.bootloader ?? 'UEFI', VM_BOOTLOADERS, 'the boot type'),
		secureBoot: flag(body.secureBoot, 'Secure boot'),
		tpm: flag(body.tpm, 'TPM'),
		cpuMode: oneOf(body.cpuMode ?? 'HOST-MODEL', VM_CPU_MODES, 'the CPU mode'),
		time: oneOf(body.time ?? 'LOCAL', VM_TIMES, 'the clock'),
		autostart: flag(body.autostart, 'Start at boot'),
		shutdownTimeout: whole(body.shutdownTimeout ?? 90, 'The shutdown wait'),
		disk,
		nic,
		cdrom
	};
	const problems = draftProblems(draft, null);
	if (problems[0]) throw new InputError(problems[0]);
	return draft;
}

/** What the checks read fresh from TrueNAS. */
export interface VmCreateContext {
	vms: readonly VmRow[] | null;
	host: Pick<VmHost, 'maxVcpus' | 'supported'>;
	/** The bridges and interfaces a network card may attach to; null when they could not be read. */
	nicChoices: readonly string[] | null;
	/** The filesystem a new disk goes in, and the dataset it would be named (null: none), when a disk is asked for. */
	parent: DatasetDetail | null;
	target: DatasetDetail | null;
}

/** Why the VM can't be made (null: it can). */
export function vmCreateBlocked(d: VmCreateDraft, ctx: VmCreateContext): string | null {
	const own = draftProblems(d, ctx.host.maxVcpus);
	if (own[0]) return own[0];
	if (!ctx.host.supported) return 'This server cannot run virtual machines (hardware virtualisation is not available), and TrueNAS refuses to make one.';
	if (ctx.vms === null) return 'The virtual machines could not be read, so Remora cannot tell whether the name is taken.';
	if (ctx.vms.some((v) => v.name.toLowerCase() === d.name.toLowerCase())) return `A virtual machine named ${d.name} exists already.`;
	if (d.disk) {
		const where = `${d.disk.parent}/${d.disk.name}`;
		const p = ctx.parent;
		if (!p) return `${d.disk.parent} does not exist.`;
		if (p.type !== 'FILESYSTEM') return `${d.disk.parent} is not a filesystem (or a pool): a volume can't hold a volume.`;
		const edit = editBlocked(p.name, p.type, p.locked);
		if (edit) return `${d.disk.parent}: ${edit}`;
		if (ctx.target) return `${where} exists already.`;
		// TrueNAS makes the disk's volume at full size, so it must fit the way a full-size volume must.
		const fit = zvolFitProblem(d.disk.size, p.available, false, formatBytes);
		if (fit) return fit;
	}
	if (d.nic) {
		if (ctx.nicChoices === null) return 'The network attachments TrueNAS offers could not be read.';
		if (!ctx.nicChoices.includes(d.nic.attach)) return `${d.nic.attach} is not one of the interfaces or bridges TrueNAS offers.`;
	}
	return null;
}

/** A step failed after the VM existed: the message says what is there now. */
export class VmCreateStepFailed extends Error {
	override name = 'VmCreateStepFailed';
}

export interface VmCreated {
	id: number;
	/** What was added to it, in words. */
	added: string[];
}

/** The calls, in this exact shape. */
export async function runVmCreate(writer: Writer, actor: Actor, d: VmCreateDraft): Promise<VmCreated> {
	const made = await writer.run(
		actor,
		'vm.create',
		[
			{
				name: d.name,
				description: d.description,
				vcpus: d.vcpus,
				cores: d.cores,
				threads: d.threads,
				memory: d.memoryMiB,
				bootloader: d.bootloader,
				enable_secure_boot: d.secureBoot,
				trusted_platform_module: d.tpm,
				cpu_mode: d.cpuMode,
				time: d.time,
				autostart: d.autostart,
				shutdown_timeout: d.shutdownTimeout,
				ensure_display_device: true
			}
		],
		`create virtual machine ${d.name} (${describeDraft(d)}${d.autostart ? ', starts at boot' : ''}${d.tpm ? ', TPM' : ''}${d.secureBoot ? ', secure boot' : ''})`
	);
	const id = made.result?.id;
	if (typeof id !== 'number') throw new VmCreateStepFailed(`TrueNAS made ${d.name} but did not say which one it is. Look at it in TrueNAS under Virtual Machines and add its devices there.`);
	const added: string[] = [];
	const fail = (what: string, err: unknown): never => {
		throw new VmCreateStepFailed(
			`The virtual machine ${d.name} was made${added.length ? ` with ${added.join(' and ')}` : ' with no devices'}, but ${what} could not be added: ${(err as Error).message} Nothing was undone: finish it, or delete it, in TrueNAS.`
		);
	};
	if (d.disk) {
		const zvol = `${d.disk.parent}/${d.disk.name}`;
		try {
			await writer.run(
				actor,
				'vm.device.create',
				[{ vm: id, attributes: { dtype: 'DISK', type: d.disk.bus, create_zvol: true, zvol_name: zvol, zvol_volsize: d.disk.size } }],
				`add a ${d.disk.bus} disk (new volume ${zvol}, ${formatBytes(d.disk.size)}) to virtual machine ${d.name}`
			);
			added.push(`a ${formatBytes(d.disk.size)} disk`);
		} catch (err) {
			fail('the disk', err);
		}
	}
	if (d.nic) {
		try {
			await writer.run(actor, 'vm.device.create', [{ vm: id, attributes: { dtype: 'NIC', type: d.nic.type, nic_attach: d.nic.attach } }], `add a ${d.nic.type} network card on ${d.nic.attach} to virtual machine ${d.name}`);
			added.push(`a network card on ${d.nic.attach}`);
		} catch (err) {
			fail('the network card', err);
		}
	}
	if (d.cdrom) {
		try {
			await writer.run(actor, 'vm.device.create', [{ vm: id, attributes: { dtype: 'CDROM', path: d.cdrom.path } }], `add a CD-ROM (${d.cdrom.path}) to virtual machine ${d.name}`);
			added.push('the installation image');
		} catch (err) {
			fail('the installation image', err);
		}
	}
	return { id, added };
}
