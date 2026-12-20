/**
 * Editing a virtual machine (user's OK 2026-12-16): `POST /api/vms/edit {action, id, …}`, admins, same-origin; `GET /api/vms/edit?id=` reads what the dialog needs.
 *
 * Five actions, each exactly one change (a disk's "also delete the volume" is a second, separately checked call):
 *   vm-update      `vm.update [id, {only the settings that differ}]`; never `devices`, NUMA sets (`nodeset`), `command_line_args`, `machine_type`, `arch_type`, hyper-V or MSR options.
 *   vm-update also takes the host cores (`cpuset`, `null` when empty) and `pin_vcpus`.
 *   device-move    `vm.device.update [deviceId, {order}]` for a disk, CD-ROM or network card: one step up or down among the bootable devices, as one or two or (to break ties) a few writes of
 *                  order numbers only (`moveInBootOrder`); never attributes, never another kind of device.
 *   device-update  `vm.device.update [deviceId, {attributes}]` for a NIC (attachment, type), a CD-ROM (image) or a display (type, resolution, address, port, web, password);
 *                  a device's attributes are sent whole, so they are read whole here, on the server, and merged with the change (the answer never leaves this file).
 *   device-add     `vm.device.create [{vm, attributes}]` for a disk (a new volume), a NIC, a CD-ROM or a display; the VM must be stopped.
 *   device-remove  `vm.device.delete [deviceId, {force: false, raw_file: false, zvol: false}]` for a disk, NIC, CD-ROM or display of a stopped VM. With a typed volume name the volume is
 *                  then deleted through the existing, separately checked `pool.dataset.delete` (never `zvol: true`).
 * PCI and USB passthrough devices can be added (`vm.device.create` with `{dtype: 'PCI', pptdev}` or `{dtype: 'USB', usb: {vendor_id, product_id}, controller_type, device: null}`) and removed, never edited:
 * only a device TrueNAS lists and says is usable, picked by the identifier TrueNAS gave (the browser never names a vendor or product), on a STOPPED VM, a PCI device with the VM's name typed.
 * **Never** `vm.delete`, `vm.clone`, raw-disk devices, a display's `wait` (the VM would not start until a client connected), a MAC address, `force`.
 * The display password is write-only: typed once, passed to `Writer.run` as `redact`, never logged, audited or returned; the audit target names fields only.
 * `generatePassword: true` (instead of a typed `password`) lets Remora choose one: the route makes it (`generateDisplayPassword`), keeps it in the saved console passwords
 * and sends it to TrueNAS, so nobody has to know it; it is refused on a running VM, where TrueNAS applies a new password only at the next start.
 */
import { formatBytes } from '../format.ts';
import { isProtectedDataset, type DatasetDetail } from '../datasets.ts';
import { USB_CONTROLLERS, pciProblem, usbProblem, type Passthrough, type UsbController } from '../vm-passthrough.ts';
import { VM_DISK_BUSES, VM_BOOTLOADERS, VM_NIC_TYPES, VM_TIMES, MIB, isoPathProblem } from '../vm-create.ts';
import {
	isBootKind,
	canMove,
	moveInBootOrder,
	normalizeCpuset,
	DISPLAY_RESOLUTIONS,
	DISPLAY_TYPES,
	EDIT_CPU_MODES,
	GENERAL_KEYS,
	describeChanges,
	displayProblems,
	generalChanges,
	generalProblems,
	type DisplaySettings,
	type EditDevice,
	type VmEditState,
	type VmGeneral
} from '../vm-edit.ts';
import type { VmHost, VmRow } from '../vms.ts';
import { zvolFitProblem } from '../zvol.ts';
import { datasetName } from './dataset-writes.ts';
import { editBlocked } from './datasets.ts';
import { InputError } from './shares.ts';
import { asObject } from './user-writes.ts';
import { runZvol, zvolBlocked, type ZvolContext } from './zvol-writes.ts';
import type { Actor, Writer } from './writer.ts';

/** A device as TrueNAS has it: server side only (it holds a display's masked password and a NIC's MAC address). */
export interface RawDevice {
	id: number;
	vm: number;
	order: number | null;
	attributes: Record<string, unknown>;
}

export type DeviceChange =
	| { kind: 'NIC'; attach?: string; type?: (typeof VM_NIC_TYPES)[number] }
	| { kind: 'CDROM'; path?: string }
	| { kind: 'DISPLAY'; type?: DisplaySettings['type']; resolution?: DisplaySettings['resolution']; bind?: string; port?: number | null; web?: boolean; password?: string; generatePassword?: true };

export type DeviceAdd =
	| { kind: 'DISK'; parent: string; name: string; size: number; bus: (typeof VM_DISK_BUSES)[number] }
	| { kind: 'NIC'; attach: string; type: (typeof VM_NIC_TYPES)[number] }
	| { kind: 'CDROM'; path: string }
	| { kind: 'DISPLAY'; type: DisplaySettings['type']; resolution: DisplaySettings['resolution']; bind: string; port: number | null; web: boolean; password?: string; generatePassword?: true }
	/** A host PCI device by TrueNAS's identifier; the VM's name typed again and the tick that the host loses the device while the VM runs. */
	| { kind: 'PCI'; device: string; confirm: string; accept: boolean }
	/** A host USB device by TrueNAS's identifier, and the virtual controller it is plugged into. */
	| { kind: 'USB'; device: string; controller: UsbController };

export type VmEditInput =
	| { action: 'device-move'; id: number; deviceId: number; direction: 'up' | 'down' }
	| { action: 'vm-update'; id: number; changes: Partial<VmGeneral> }
	| { action: 'device-update'; id: number; deviceId: number; change: DeviceChange }
	| { action: 'device-add'; id: number; device: DeviceAdd }
	| { action: 'device-remove'; id: number; deviceId: number; confirm: string; deleteVolume: string | null };

const ACTIONS = ['vm-update', 'device-update', 'device-move', 'device-add', 'device-remove'] as const;

function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
	if (typeof v !== 'string' || !list.includes(v as T)) throw new InputError(`Pick ${what} from the list.`);
	return v as T;
}
const whole = (v: unknown, what: string): number => {
	if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new InputError(`${what} must be a whole number.`);
	return v;
};
const flag = (v: unknown, what: string): boolean => {
	if (typeof v !== 'boolean') throw new InputError(`${what} must be on or off.`);
	return v;
};
const str = (v: unknown, what: string): string => {
	if (typeof v !== 'string') throw new InputError(`${what} must be text.`);
	return v.trim();
};
const secret = (v: unknown): string => {
	if (typeof v !== 'string') throw new InputError('The password must be text.');
	return v;
};
const portOf = (v: unknown): number | null => (v === null ? null : whole(v, 'The display port'));

/** The browser's JSON, every key checked: nothing the action does not name gets through. */
export function parseVmEditInput(raw: unknown): VmEditInput {
	const probe = asObject(raw, ['action', 'id', 'deviceId', 'changes', 'change', 'device', 'confirm', 'deleteVolume', 'direction']);
	const action = oneOf(probe.action, ACTIONS, 'an action');
	const id = whole(probe.id, 'Which virtual machine?');
	if (id < 0) throw new InputError('Which virtual machine?');
	const only = (keys: readonly string[]) => asObject(raw, ['action', 'id', ...keys]);
	switch (action) {
		case 'vm-update': {
			only(['changes']);
			const c = asObject(probe.changes, GENERAL_KEYS);
			const changes: Record<string, unknown> = {};
			if (c.name !== undefined) changes.name = str(c.name, 'The name');
			if (c.description !== undefined) changes.description = str(c.description, 'The description');
			for (const k of ['vcpus', 'cores', 'threads', 'memoryMiB', 'shutdownTimeout'] as const) if (c[k] !== undefined) changes[k] = whole(c[k], k);
			for (const k of ['secureBoot', 'tpm', 'autostart'] as const) if (c[k] !== undefined) changes[k] = flag(c[k], k);
			if (c.bootloader !== undefined) changes.bootloader = oneOf(c.bootloader, VM_BOOTLOADERS, 'the boot type');
			if (c.cpuMode !== undefined) changes.cpuMode = oneOf(c.cpuMode, EDIT_CPU_MODES, 'the CPU mode');
			if (c.time !== undefined) changes.time = oneOf(c.time, VM_TIMES, 'the clock');
			if (c.cpuset !== undefined) changes.cpuset = str(c.cpuset, 'The host cores');
			if (c.pinVcpus !== undefined) changes.pinVcpus = flag(c.pinVcpus, 'CPU pinning');
			return { action, id, changes: changes as Partial<VmGeneral> };
		}
		case 'device-move': {
			only(['deviceId', 'direction']);
			return { action, id, deviceId: whole(probe.deviceId, 'Which device?'), direction: oneOf(probe.direction, ['up', 'down'] as const, 'a direction') };
		}
		case 'device-update': {
			only(['deviceId', 'change']);
			const deviceId = whole(probe.deviceId, 'Which device?');
			const c0 = asObject(probe.change, ['kind', 'attach', 'type', 'path', 'resolution', 'bind', 'port', 'web', 'password', 'generatePassword']);
			const kind = oneOf(c0.kind, ['NIC', 'CDROM', 'DISPLAY'] as const, 'a device kind');
			if (kind === 'NIC') {
				const c = asObject(c0, ['kind', 'attach', 'type']);
				return { action, id, deviceId, change: { kind, ...(c.attach !== undefined ? { attach: str(c.attach, 'The network attachment') } : {}), ...(c.type !== undefined ? { type: oneOf(c.type, VM_NIC_TYPES, 'the card type') } : {}) } };
			}
			if (kind === 'CDROM') {
				const c = asObject(c0, ['kind', 'path']);
				return { action, id, deviceId, change: { kind, ...(c.path !== undefined ? { path: str(c.path, 'The image path') } : {}) } };
			}
			const c = asObject(c0, ['kind', 'type', 'resolution', 'bind', 'port', 'web', 'password', 'generatePassword']);
			if (c.generatePassword !== undefined && c.generatePassword !== true) throw new InputError('generatePassword can only be true.');
			if (c.generatePassword && c.password !== undefined) throw new InputError('Type a password or let Remora choose one, not both.');
			return {
				action,
				id,
				deviceId,
				change: {
					kind,
					...(c.type !== undefined ? { type: oneOf(c.type, DISPLAY_TYPES, 'the display type') } : {}),
					...(c.resolution !== undefined ? { resolution: oneOf(c.resolution, DISPLAY_RESOLUTIONS, 'the resolution') } : {}),
					...(c.bind !== undefined ? { bind: str(c.bind, 'The address') } : {}),
					...(c.port !== undefined ? { port: portOf(c.port) } : {}),
					...(c.web !== undefined ? { web: flag(c.web, 'Web access') } : {}),
					...(c.password !== undefined ? { password: secret(c.password) } : {}),
					...(c.generatePassword ? { generatePassword: true as const } : {})
				}
			};
		}
		case 'device-add': {
			only(['device']);
			const d0 = asObject(probe.device, ['kind', 'parent', 'name', 'size', 'bus', 'attach', 'type', 'path', 'resolution', 'bind', 'port', 'web', 'password', 'generatePassword', 'device', 'controller', 'confirm', 'accept']);
				const kind = oneOf(d0.kind, ['DISK', 'NIC', 'CDROM', 'DISPLAY', 'PCI', 'USB'] as const, 'a device kind');
				if (kind === 'PCI') {
					const d = asObject(d0, ['kind', 'device', 'confirm', 'accept']);
					return { action, id, device: { kind, device: str(d.device, 'The PCI device'), confirm: d.confirm === undefined ? '' : str(d.confirm, 'The confirmation'), accept: d.accept === true } };
				}
				if (kind === 'USB') {
					const d = asObject(d0, ['kind', 'device', 'controller']);
					return { action, id, device: { kind, device: str(d.device, 'The USB device'), controller: oneOf(d.controller, USB_CONTROLLERS, 'the USB controller type') } };
				}
			if (kind === 'DISK') {
				const d = asObject(d0, ['kind', 'parent', 'name', 'size', 'bus']);
				const parent = datasetName(d.parent, 'Parent');
				if (isProtectedDataset(parent)) throw new InputError('Remora leaves system datasets alone.');
				return { action, id, device: { kind, parent, name: str(d.name, 'The volume name'), size: whole(d.size, 'The disk size'), bus: oneOf(d.bus, VM_DISK_BUSES, 'the disk type') } };
			}
			if (kind === 'NIC') {
				const d = asObject(d0, ['kind', 'attach', 'type']);
				return { action, id, device: { kind, attach: str(d.attach, 'The network attachment'), type: oneOf(d.type, VM_NIC_TYPES, 'the card type') } };
			}
			if (kind === 'CDROM') {
				const d = asObject(d0, ['kind', 'path']);
				return { action, id, device: { kind, path: str(d.path, 'The image path') } };
			}
			const d = asObject(d0, ['kind', 'type', 'resolution', 'bind', 'port', 'web', 'password', 'generatePassword']);
			if (d.generatePassword !== undefined && d.generatePassword !== true) throw new InputError('generatePassword can only be true.');
			if (d.generatePassword && d.password !== undefined && d.password !== '') throw new InputError('Type a password or let Remora choose one, not both.');
			return {
				action,
				id,
				device: {
					kind,
					type: oneOf(d.type, DISPLAY_TYPES, 'the display type'),
					resolution: oneOf(d.resolution ?? '1024x768', DISPLAY_RESOLUTIONS, 'the resolution'),
					bind: str(d.bind, 'The address'),
					port: d.port === undefined ? null : portOf(d.port),
					web: d.web === undefined ? false : flag(d.web, 'Web access'),
					...(d.password !== undefined && d.password !== '' ? { password: secret(d.password) } : {}),
					...(d.generatePassword ? { generatePassword: true as const } : {})
				}
			};
		}
		case 'device-remove': {
			only(['deviceId', 'confirm', 'deleteVolume']);
			return {
				action,
				id,
				deviceId: whole(probe.deviceId, 'Which device?'),
				confirm: probe.confirm === undefined ? '' : str(probe.confirm, 'The confirmation'),
				deleteVolume: probe.deleteVolume === undefined || probe.deleteVolume === null ? null : str(probe.deleteVolume, 'The volume name')
			};
		}
	}
}

// --- what is read ---------------------------------------------------------------------------------------------------------------------------

const asRec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const asStr = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const asNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function toRawDevices(rows: unknown): RawDevice[] {
	const out: RawDevice[] = [];
	for (const r of Array.isArray(rows) ? rows : []) {
		const o = asRec(r);
		const id = asNum(o.id);
		const vm = asNum(o.vm);
		if (id === null || vm === null) continue;
		out.push({ id, vm, order: asNum(o.order), attributes: asRec(o.attributes) });
	}
	return out;
}

const ZVOL_PREFIX = '/dev/zvol/';

/** The device as the dialog shows it: named fields only, never a password or a MAC address. */
export function toEditDevice(d: RawDevice): EditDevice {
	const a = d.attributes;
	const base = { id: d.id, order: d.order ?? 1000 };
	switch (a.dtype) {
		case 'NIC':
			return { ...base, kind: 'NIC', attach: asStr(a.nic_attach), nicType: a.type === 'E1000' ? 'E1000' : a.type === 'VIRTIO' ? 'VIRTIO' : null };
		case 'CDROM':
			return { ...base, kind: 'CDROM', path: asStr(a.path) };
		case 'DISK': {
			const path = asStr(a.path);
			return { ...base, kind: 'DISK', path, diskBus: a.type === 'AHCI' ? 'AHCI' : a.type === 'VIRTIO' ? 'VIRTIO' : null, zvol: path?.startsWith(ZVOL_PREFIX) ? path.slice(ZVOL_PREFIX.length) : null };
		}
		case 'DISPLAY':
			return {
				...base,
				kind: 'DISPLAY',
				display: {
					type: a.type === 'VNC' ? 'VNC' : 'SPICE',
					resolution: (DISPLAY_RESOLUTIONS as readonly string[]).includes(String(a.resolution)) ? (a.resolution as DisplaySettings['resolution']) : '1024x768',
					bind: asStr(a.bind) ?? '127.0.0.1',
					port: asNum(a.port),
					web: a.web === true,
					passwordSet: typeof a.password === 'string' && a.password.length > 0
				}
			};
		case 'PCI':
			return { ...base, kind: 'PCI', pci: { device: asStr(a.pptdev) } };
		case 'USB': {
			const u = asRec(a.usb);
			return { ...base, kind: 'USB', usb: { vendorId: asStr(u.vendor_id), productId: asStr(u.product_id), controller: asStr(a.controller_type), device: asStr(a.device) } };
		}
		default:
			return { ...base, kind: 'OTHER' };
	}
}

/** The settings with the requested changes applied; the host cores are written the way TrueNAS keeps them, so "1,0" and "0-1" are the same set. */
export function applyChanges(now: VmGeneral, changes: Partial<VmGeneral>): VmGeneral {
	const next = { ...now, ...changes } as VmGeneral;
	if (changes.cpuset !== undefined) next.cpuset = normalizeCpuset(changes.cpuset) ?? changes.cpuset;
	return next;
}

export function generalOf(vm: VmRow): VmGeneral {
	return {
		name: vm.name,
		description: vm.description,
		vcpus: vm.vcpus,
		cores: vm.cores,
		threads: vm.threads,
		memoryMiB: Math.round(vm.memory / MIB),
		bootloader: vm.uefi ? 'UEFI' : 'UEFI_CSM',
		secureBoot: vm.secureBoot,
		tpm: vm.tpm,
		cpuMode: (EDIT_CPU_MODES as readonly string[]).includes(vm.cpuMode) ? (vm.cpuMode as VmGeneral['cpuMode']) : 'CUSTOM',
		time: vm.time,
		autostart: vm.autostart,
		shutdownTimeout: vm.shutdownTimeout,
		cpuset: normalizeCpuset(vm.cpuset ?? '') ?? vm.cpuset ?? '',
		pinVcpus: vm.pinVcpus
	};
}

export function toEditState(vm: VmRow, vms: readonly VmRow[], raw: readonly RawDevice[], host: VmHost, nics: string[] | null, binds: string[] | null, consolePassword: VmEditState['consolePassword'] = 'unavailable', passthrough: Passthrough = { iommu: null, pci: null, usb: null, controllers: null }): VmEditState {
	return {
		id: vm.id,
		state: vm.state,
		general: generalOf(vm),
		devices: raw.filter((d) => d.vm === vm.id).map(toEditDevice).sort((a, b) => a.order - b.order || a.id - b.id),
		names: vms.filter((v) => v.id !== vm.id).map((v) => v.name),
		host: { maxVcpus: host.maxVcpus, availableMemory: host.availableMemory, supported: host.supported, cores: host.cores },
		nics,
		binds,
		passthrough,
		consolePassword
	};
}

// --- the checks -----------------------------------------------------------------------------------------------------------------------------

/** What the checks read fresh from TrueNAS. */
export interface VmEditContext {
	vms: readonly VmRow[] | null;
	host: Pick<VmHost, 'maxVcpus' | 'supported' | 'cores'>;
	devices: readonly RawDevice[] | null;
	nicChoices: readonly string[] | null;
	bindChoices: readonly string[] | null;
	/** What the host offers for PCI and USB passthrough (only read when a PCI or USB device is being added). */
	passthrough?: Passthrough | null;
	/** A new disk: its parent and the dataset it would be. */
	parent: DatasetDetail | null;
	target: DatasetDetail | null;
	/** Removing a disk with its volume: the volume as it is now, and what uses it besides the VM. */
	volume: DatasetDetail | null;
	volumeUsedBy: readonly string[];
	volumeUnknown: readonly string[];
}

const settingsOf = (a: Record<string, unknown>): DisplaySettings & { passwordSet: boolean } => toEditDevice({ id: 0, vm: 0, order: 0, attributes: a }).display!;

/** Why the change can't be made (null: it can). */
export function vmEditBlocked(input: VmEditInput, ctx: VmEditContext): string | null {
	if (ctx.vms === null) return 'The virtual machines could not be read, so nothing is changed.';
	const vm = ctx.vms.find((v) => v.id === input.id);
	if (!vm) return 'That virtual machine is gone. Reload the list.';
	switch (input.action) {
		case 'vm-update': {
			const now = generalOf(vm);
			const next = applyChanges(now, input.changes);
			const diff = generalChanges(now, next);
			if (!Object.keys(diff).length) return 'Nothing to change.';
			// A set of cores is checked against the server's own core count, which must be known.
			if (diff.cpuset && ctx.host.cores === null) return 'The number of cores in this server could not be read, so the host cores are not changed.';
			const own = generalProblems(next, ctx.host.maxVcpus, ctx.host.cores);
			if (own[0]) return own[0];
			if (diff.name && ctx.vms.some((v) => v.id !== vm.id && v.name.toLowerCase() === next.name.toLowerCase())) return `A virtual machine named ${next.name} exists already.`;
			return null;
		}
		case 'device-move': {
			if (ctx.devices === null) return 'The devices could not be read, so nothing is changed.';
			const mine = ctx.devices.filter((d) => d.vm === vm.id).map(toEditDevice);
			const dev = mine.find((d) => d.id === input.deviceId);
			if (!dev) return 'That device is gone. Reload the list.';
			if (!isBootKind(dev.kind)) return 'Only a disk, a CD-ROM or a network card takes part in the boot order.';
			if (!canMove(mine, dev.id, input.direction)) return `That device is already ${input.direction === 'up' ? 'first' : 'last'} in the boot order.`;
			return null;
		}
		case 'device-update': {
			if (ctx.devices === null) return 'The devices could not be read, so nothing is changed.';
			const dev = ctx.devices.find((d) => d.id === input.deviceId && d.vm === vm.id);
			if (!dev) return 'That device is gone. Reload the list.';
			const kind = dev.attributes.dtype;
			const c = input.change;
			if (kind !== c.kind) return `That device is not a ${c.kind === 'CDROM' ? 'CD-ROM' : c.kind === 'NIC' ? 'network card' : 'display'}.`;
			if (c.kind === 'NIC') {
				const attachChanged = c.attach !== undefined && c.attach !== dev.attributes.nic_attach;
				const typeChanged = c.type !== undefined && c.type !== dev.attributes.type;
				if (!attachChanged && !typeChanged) return 'Nothing to change.';
				if (attachChanged) {
					if (ctx.nicChoices === null) return 'The network attachments TrueNAS offers could not be read.';
					if (!ctx.nicChoices.includes(c.attach!)) return `${c.attach} is not one of the interfaces or bridges TrueNAS offers.`;
				}
				return null;
			}
			if (c.kind === 'CDROM') {
				if (c.path === undefined || c.path === dev.attributes.path) return 'Nothing to change.';
				return isoPathProblem(c.path);
			}
			const now = settingsOf(dev.attributes);
			const next: DisplaySettings = { type: c.type ?? now.type, resolution: c.resolution ?? now.resolution, bind: c.bind ?? now.bind, port: c.port === undefined ? now.port : c.port, web: c.web ?? now.web };
			const same = (Object.keys(next) as Array<keyof DisplaySettings>).every((k) => now[k] === next[k]);
			if (same && c.password === undefined && !c.generatePassword) return 'Nothing to change.';
			if (c.generatePassword && vm.state !== 'STOPPED') return 'Shut the virtual machine down first: TrueNAS applies a new display password only when the machine starts, so a password Remora chose now would not work until then.';
			const problems = displayProblems(next, c.password ?? null);
			if (problems[0]) return problems[0];
			if (next.bind !== now.bind) {
				if (ctx.bindChoices === null) return 'The addresses TrueNAS offers could not be read.';
				if (!ctx.bindChoices.includes(next.bind)) return `${next.bind} is not one of the addresses TrueNAS offers for a display.`;
			}
			return null;
		}
		case 'device-add': {
			if (vm.state !== 'STOPPED') return 'Shut the virtual machine down first: devices are added and removed while it is stopped.';
			if (ctx.devices === null) return 'The devices could not be read, so nothing is added.';
			const d = input.device;
			if (d.kind === 'DISK') {
				const where = `${d.parent}/${d.name}`;
				if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(d.name) || d.name.length > 200) return 'A volume name uses letters, digits and _ . : - only, and starts with a letter or digit.';
				if (d.size < 64 * MIB || d.size % MIB !== 0) return 'The disk must be a whole number of MiB, at least 64 MiB.';
				const p = ctx.parent;
				if (!p) return `${d.parent} does not exist.`;
				if (p.type !== 'FILESYSTEM') return `${d.parent} is not a filesystem (or a pool): a volume can't hold a volume.`;
				const edit = editBlocked(p.name, p.type, p.locked);
				if (edit) return `${d.parent}: ${edit}`;
				if (ctx.target) return `${where} exists already.`;
				return zvolFitProblem(d.size, p.available, false, formatBytes);
			}
			if (d.kind === 'NIC') {
				if (ctx.nicChoices === null) return 'The network attachments TrueNAS offers could not be read.';
				return ctx.nicChoices.includes(d.attach) ? null : `${d.attach} is not one of the interfaces or bridges TrueNAS offers.`;
			}
			if (d.kind === 'CDROM') return isoPathProblem(d.path);
			if (d.kind === 'PCI') {
				const pt = ctx.passthrough;
				if (!pt || pt.pci === null) return 'The PCI devices TrueNAS offers could not be read, so nothing is added.';
				const c = pt.pci.find((x) => x.id === d.device);
				const bad = pciProblem(c, pt.iommu, pt.pci);
				if (bad) return bad;
				if (ctx.devices.some((x) => x.vm === vm.id && x.attributes.dtype === 'PCI' && x.attributes.pptdev === d.device)) return `${c!.description} is already one of this virtual machine's devices.`;
				// One device can only belong to one VM that may run; another VM holding it is the person's to sort out.
				if (d.confirm !== vm.name) return `Type the virtual machine's name (${vm.name}) to give it a PCI device.`;
				if (!d.accept) return 'Tick the box to say you know the host loses this device while the virtual machine runs.';
				return null;
			}
			if (d.kind === 'USB') {
				const pt = ctx.passthrough;
				if (!pt || pt.usb === null) return 'The USB devices TrueNAS offers could not be read, so nothing is added.';
				const c = pt.usb.find((x) => x.id === d.device);
				const bad = usbProblem(c, d.controller, pt.controllers);
				if (bad) return bad;
				if (ctx.devices.some((x) => x.vm === vm.id && x.attributes.dtype === 'USB' && asRec(x.attributes.usb).vendor_id === c!.vendorId && asRec(x.attributes.usb).product_id === c!.productId)) return `${c!.description} is already one of this virtual machine's devices.`;
				return null;
			}
			if (ctx.devices.some((x) => x.vm === vm.id && x.attributes.dtype === 'DISPLAY')) return 'This virtual machine has a display already. Change that one.';
			if (!d.password && !d.generatePassword) return 'TrueNAS needs a password on every display.';
			const problems = displayProblems({ type: d.type, resolution: d.resolution, bind: d.bind, port: d.port, web: d.web }, d.password ?? null);
			if (problems[0]) return problems[0];
			if (ctx.bindChoices === null) return 'The addresses TrueNAS offers could not be read.';
			return ctx.bindChoices.includes(d.bind) ? null : `${d.bind} is not one of the addresses TrueNAS offers for a display.`;
		}
		case 'device-remove': {
			if (vm.state !== 'STOPPED') return 'Shut the virtual machine down first: devices are added and removed while it is stopped.';
			if (ctx.devices === null) return 'The devices could not be read, so nothing is removed.';
			const dev = ctx.devices.find((d) => d.id === input.deviceId && d.vm === vm.id);
			if (!dev) return 'That device is gone. Reload the list.';
			const kind = dev.attributes.dtype;
			if (kind !== 'DISK' && kind !== 'NIC' && kind !== 'CDROM' && kind !== 'DISPLAY' && kind !== 'PCI' && kind !== 'USB') return 'Remora only removes disks, network cards, CD-ROMs, displays and PCI and USB devices. Remove this device in TrueNAS.';
			if (kind === 'DISK' && input.confirm !== vm.name) return `Type the virtual machine's name (${vm.name}) to remove a disk.`;
			if (input.deleteVolume !== null) {
				if (kind !== 'DISK') return 'Only a disk has a volume to delete.';
				const zvol = toEditDevice(dev).zvol;
				if (!zvol) return 'This disk is not a ZFS volume, so there is no volume to delete.';
				if (input.deleteVolume !== zvol) return `Type the volume's name (${zvol}) to delete it too.`;
				const z = ctx.volume;
				if (!z) return `${zvol} does not exist.`;
				if (z.snapshots > 0) return `The volume has ${z.snapshots} snapshot${z.snapshots === 1 ? '' : 's'}: remove the disk without deleting it, or delete the snapshots first.`;
				if (z.children > 0) return 'The volume has datasets below it.';
				if (ctx.volumeUsedBy.length) return `The volume is also used by ${ctx.volumeUsedBy.join('; ')}.`;
				if (ctx.volumeUnknown.length) return `Could not check whether ${ctx.volumeUnknown.join(' or ')} uses the volume, so it is not deleted.`;
			}
			return null;
		}
	}
}

// --- the calls ------------------------------------------------------------------------------------------------------------------------------

export interface VmEditResult {
	done: VmEditInput['action'];
	/** A disk's volume: deleted, or left with the reason. */
	volume?: { deleted: boolean; reason?: string };
	/** The change only applies at the next start of a running VM. */
	appliesAtNextStart: boolean;
}

/** What the display's password is to be: Remora's own choice (no one types it). */
export const wantsGeneratedPassword = (input: VmEditInput): boolean =>
	(input.action === 'device-update' && input.change.kind === 'DISPLAY' && input.change.generatePassword === true) || (input.action === 'device-add' && input.device.kind === 'DISPLAY' && input.device.generatePassword === true);

/** The same request with the password Remora chose filled in (the flag stays, so the audit entry can say who chose it). */
export function withPassword(input: VmEditInput, password: string): VmEditInput {
	if (input.action === 'device-update' && input.change.kind === 'DISPLAY') {
		return { ...input, change: { ...input.change, password } };
	}
	if (input.action === 'device-add' && input.device.kind === 'DISPLAY') {
		return { ...input, device: { ...input.device, password } };
	}
	return input;
}

const BOOT_WORD = { DISK: 'disk', CDROM: 'CD-ROM', NIC: 'network card' } as const;
const KIND_WORD = { NIC: 'network card', CDROM: 'CD-ROM', DISPLAY: 'display', DISK: 'disk', PCI: 'PCI device', USB: 'USB device' } as const;

/** Sends what `vmEditBlocked` allowed, each call in exactly the shape described at the top. */
export async function runVmEdit(writer: Writer, actor: Actor, input: VmEditInput, ctx: VmEditContext & { readVolume?: (name: string) => Promise<ZvolContext> }): Promise<VmEditResult> {
	const vm = ctx.vms!.find((v) => v.id === input.id)!;
	const running = vm.state === 'RUNNING';
	switch (input.action) {
		case 'vm-update': {
			const now = generalOf(vm);
			const diff = generalChanges(now, applyChanges(now, input.changes));
			const body: Record<string, unknown> = {};
			if (diff.name !== undefined) body.name = diff.name;
			if (diff.description !== undefined) body.description = diff.description;
			if (diff.vcpus !== undefined) body.vcpus = diff.vcpus;
			if (diff.cores !== undefined) body.cores = diff.cores;
			if (diff.threads !== undefined) body.threads = diff.threads;
			if (diff.memoryMiB !== undefined) body.memory = diff.memoryMiB;
			if (diff.bootloader !== undefined) body.bootloader = diff.bootloader;
			if (diff.secureBoot !== undefined) body.enable_secure_boot = diff.secureBoot;
			if (diff.tpm !== undefined) body.trusted_platform_module = diff.tpm;
			if (diff.cpuMode !== undefined) body.cpu_mode = diff.cpuMode;
			if (diff.time !== undefined) body.time = diff.time;
			if (diff.autostart !== undefined) body.autostart = diff.autostart;
			if (diff.shutdownTimeout !== undefined) body.shutdown_timeout = diff.shutdownTimeout;
			// The cores go as TrueNAS keeps them (sorted, runs joined); an empty set is `null`: no limit.
			if (diff.cpuset !== undefined) body.cpuset = diff.cpuset === '' ? null : diff.cpuset;
			if (diff.pinVcpus !== undefined) body.pin_vcpus = diff.pinVcpus;
			// The audit names the settings, never a description's text.
			await writer.run(actor, 'vm.update', [vm.id, body], `change virtual machine ${vm.name} (${describeChanges(diff)})`);
			return { done: input.action, appliesAtNextStart: running };
		}
		case 'device-move': {
			const mine = ctx.devices!.filter((d) => d.vm === vm.id).map(toEditDevice);
			const dev = mine.find((d) => d.id === input.deviceId)!;
			const steps = moveInBootOrder(mine, dev.id, input.direction);
			const word = BOOT_WORD[dev.kind as 'DISK' | 'CDROM' | 'NIC'];
			let done = 0;
			for (const step of steps) {
				const who = mine.find((d) => d.id === step.id)!;
				// Exactly this shape: one order number and nothing else.
				try {
					await writer.run(actor, 'vm.device.update', [step.id, { order: step.order }], `move the ${word} ${input.direction} in the boot order of virtual machine ${vm.name} (the ${(KIND_WORD as Record<string, string>)[who.kind] ?? 'device'} gets order number ${step.order})`);
				} catch (err) {
					if (done === 0) throw err;
					throw new Error(`${(err as Error).message} (${done} of ${steps.length} order numbers were already changed, so the boot order may be in between: open the list again and move the device once more.)`);
				}
				done++;
			}
			return { done: input.action, appliesAtNextStart: running };
		}
		case 'device-update': {
			const dev = ctx.devices!.find((d) => d.id === input.deviceId)!;
			const c = input.change;
			const attributes: Record<string, unknown> = { ...dev.attributes };
			const fields: string[] = [];
			const redact: string[] = [];
			if (c.kind === 'NIC') {
				if (c.attach !== undefined && c.attach !== attributes.nic_attach) {
					attributes.nic_attach = c.attach;
					fields.push('attachment');
				}
				if (c.type !== undefined && c.type !== attributes.type) {
					attributes.type = c.type;
					fields.push('type');
				}
			} else if (c.kind === 'CDROM') {
				attributes.path = c.path;
				fields.push('image');
			} else {
				const now = settingsOf(dev.attributes);
				// The read key sees a password only as stars, and sending those back could store them as the password: leave it out unless a new one is typed.
				delete attributes.password;
				if (c.type !== undefined && c.type !== now.type) {
					attributes.type = c.type;
					fields.push('type');
				}
				if (c.resolution !== undefined && c.resolution !== now.resolution) {
					attributes.resolution = c.resolution;
					fields.push('resolution');
				}
				if (c.bind !== undefined && c.bind !== now.bind) {
					attributes.bind = c.bind;
					fields.push('address');
				}
				if (c.port !== undefined && c.port !== now.port) {
					attributes.port = c.port;
					fields.push('port');
				}
				if (c.web !== undefined && c.web !== now.web) {
					attributes.web = c.web;
					fields.push('web access');
				}
				if (c.password !== undefined) {
					attributes.password = c.password;
					redact.push(c.password);
					fields.push(c.generatePassword ? 'password chosen by Remora' : 'password set');
				}
			}
			await writer.run(actor, 'vm.device.update', [dev.id, { attributes }], `change the ${KIND_WORD[c.kind]} of virtual machine ${vm.name} (${fields.join(', ')})`, redact);
			return { done: input.action, appliesAtNextStart: running };
		}
		case 'device-add': {
			const d = input.device;
			if (d.kind === 'DISK') {
				const zvol = `${d.parent}/${d.name}`;
				await writer.run(actor, 'vm.device.create', [{ vm: vm.id, attributes: { dtype: 'DISK', type: d.bus, create_zvol: true, zvol_name: zvol, zvol_volsize: d.size } }], `add a ${d.bus} disk (new volume ${zvol}, ${formatBytes(d.size)}) to virtual machine ${vm.name}`);
			} else if (d.kind === 'NIC') {
				await writer.run(actor, 'vm.device.create', [{ vm: vm.id, attributes: { dtype: 'NIC', type: d.type, nic_attach: d.attach } }], `add a ${d.type} network card on ${d.attach} to virtual machine ${vm.name}`);
			} else if (d.kind === 'PCI') {
				const c = ctx.passthrough!.pci!.find((x) => x.id === d.device)!;
				// Exactly this shape: the identifier TrueNAS gave, nothing else.
				await writer.run(actor, 'vm.device.create', [{ vm: vm.id, attributes: { dtype: 'PCI', pptdev: c.id } }], `add the PCI device ${c.description}${c.address ? ` (${c.address})` : ''} to virtual machine ${vm.name}`);
			} else if (d.kind === 'USB') {
				const c = ctx.passthrough!.usb!.find((x) => x.id === d.device)!;
				await writer.run(actor, 'vm.device.create', [{ vm: vm.id, attributes: { dtype: 'USB', usb: { vendor_id: c.vendorId, product_id: c.productId }, controller_type: d.controller, device: null } }], `add the USB device ${c.description} (${c.vendorId}:${c.productId}, on a ${d.controller} controller) to virtual machine ${vm.name}`);
			} else if (d.kind === 'CDROM') {
				await writer.run(actor, 'vm.device.create', [{ vm: vm.id, attributes: { dtype: 'CDROM', path: d.path } }], `add a CD-ROM (${d.path}) to virtual machine ${vm.name}`);
			} else {
				await writer.run(
					actor,
					'vm.device.create',
					[{ vm: vm.id, attributes: { dtype: 'DISPLAY', type: d.type, resolution: d.resolution, bind: d.bind, port: d.port, web: d.web, wait: false, ...(d.password ? { password: d.password } : {}) } }],
					`add a ${d.type} display (${d.resolution}, listening on ${d.bind}${d.password ? (d.generatePassword ? ', with a password chosen by Remora' : ', with a password') : ''}) to virtual machine ${vm.name}`,
					d.password ? [d.password] : []
				);
			}
			return { done: input.action, appliesAtNextStart: false };
		}
		case 'device-remove': {
			const dev = ctx.devices!.find((d) => d.id === input.deviceId)!;
			const shown = toEditDevice(dev);
			const kind = dev.attributes.dtype as keyof typeof KIND_WORD;
			const what = kind === 'PCI' ? `PCI device${shown.pci?.device ? ` ${shown.pci.device}` : ''}` : kind === 'USB' ? `USB device${shown.usb?.vendorId ? ` ${shown.usb.vendorId}:${shown.usb.productId ?? ''}` : ''}` : kind === 'DISK' ? `disk ${shown.zvol ?? shown.path ?? ''}`.trim() : kind === 'NIC' ? `network card${shown.attach ? ` on ${shown.attach}` : ''}` : kind === 'CDROM' ? `CD-ROM${shown.path ? ` (${shown.path})` : ''}` : 'display';
			// Exactly this shape: nothing forced, no raw file and no volume deleted by this call.
			await writer.run(actor, 'vm.device.delete', [dev.id, { force: false, raw_file: false, zvol: false }], `remove the ${what} from virtual machine ${vm.name}`);
			if (input.deleteVolume === null || !shown.zvol) return { done: input.action, appliesAtNextStart: false };
			// The volume goes through the checked volume delete, on a fresh read now that the VM no longer holds it.
			try {
				const zctx = await ctx.readVolume!(shown.zvol);
				const blocked = zvolBlocked({ action: 'zvol-delete', name: shown.zvol }, zctx);
				if (blocked) return { done: input.action, appliesAtNextStart: false, volume: { deleted: false, reason: blocked } };
				await runZvol(writer, actor, { action: 'zvol-delete', name: shown.zvol }, zctx);
				return { done: input.action, appliesAtNextStart: false, volume: { deleted: true } };
			} catch (err) {
				return { done: input.action, appliesAtNextStart: false, volume: { deleted: false, reason: (err as Error).message } };
			}
		}
	}
}
