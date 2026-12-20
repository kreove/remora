/**
 * Editing a virtual machine (user's OK 2026-12-16: "allow to edit vm settings": general settings, network card and CD-ROM, display, and adding and
 * removing devices). The shapes the dialog and the server share, and the pure rules. Settings TrueNAS keeps but Remora does not offer: CPU pinning,
 * NUMA sets, command-line arguments, machine type, hyper-V options, raw-disk devices, a disk's own settings. CPU pinning (host cores and one-to-one pinning) and the boot order (move a disk, CD-ROM or network card up or down) were added later. PCI and USB devices can be added and removed (never edited), see vm-passthrough.ts.
 * An edit to a running VM only takes effect at its next start.
 */
import type { Passthrough } from './vm-passthrough.ts';
import { MIB, draftProblems, isoPathProblem, type VmCreateDraft, type VmBootloader, type VmDiskBus, type VmNicType, type VmTime } from './vm-create.ts';

export const EDIT_CPU_MODES = ['HOST-MODEL', 'HOST-PASSTHROUGH', 'CUSTOM'] as const;
export type EditCpuMode = (typeof EDIT_CPU_MODES)[number];
export const DISPLAY_TYPES = ['VNC', 'SPICE'] as const;
export type DisplayType = (typeof DISPLAY_TYPES)[number];
export const DISPLAY_RESOLUTIONS = ['1920x1200', '1920x1080', '1600x1200', '1600x900', '1400x1050', '1280x1024', '1280x720', '1024x768', '800x600', '640x480'] as const;
export type DisplayResolution = (typeof DISPLAY_RESOLUTIONS)[number];

/** The settings of a VM that Remora edits, in the units the form uses. */
export interface VmGeneral {
	name: string;
	description: string;
	vcpus: number;
	cores: number;
	threads: number;
	memoryMiB: number;
	bootloader: VmBootloader;
	secureBoot: boolean;
	tpm: boolean;
	cpuMode: EditCpuMode;
	time: VmTime;
	autostart: boolean;
	shutdownTimeout: number;
	/** Host cores the VM may run on, in Linux's list form ("0-3,8"); empty: any core. */
	cpuset: string;
	/** Pin each virtual CPU to one of those host cores. */
	pinVcpus: boolean;
}

export const GENERAL_KEYS = ['name', 'description', 'vcpus', 'cores', 'threads', 'memoryMiB', 'bootloader', 'secureBoot', 'tpm', 'cpuMode', 'time', 'autostart', 'shutdownTimeout', 'cpuset', 'pinVcpus'] as const satisfies ReadonlyArray<keyof VmGeneral>;

/** What is wrong with the settings as a whole, without asking TrueNAS anything (the same rules as creating a VM). */
export function generalProblems(g: VmGeneral, maxVcpus: number | null, hostCores: number | null = null): string[] {
	const draft: VmCreateDraft = { ...g, cpuMode: g.cpuMode === 'CUSTOM' ? 'CUSTOM' : 'HOST-MODEL', disk: null, nic: null, cdrom: null };
	const pin = pinProblem(g.cpuset, g.pinVcpus, g.vcpus * g.cores * g.threads, hostCores);
	return [...draftProblems(draft, maxVcpus), ...(pin ? [pin] : [])];
}

// --- CPU pinning ---------------------------------------------------------------------------------------------------------------------------

/** The most host cores a set may name (Linux's own limit is far above any machine this talks to). */
export const MAX_HOST_CORE = 4095;

/** The cores a set in Linux's list form names ("0-3,8" is 0, 1, 2, 3 and 8), or null when it is not a valid set. Empty text is the empty set. */
export function parseCpuset(text: string): number[] | null {
	const t = text.trim();
	if (t === '') return [];
	const out = new Set<number>();
	for (const part of t.split(',')) {
		const m = /^(\d{1,4})(?:-(\d{1,4}))?$/.exec(part.trim());
		if (!m) return null;
		const lo = Number(m[1]);
		const hi = m[2] === undefined ? lo : Number(m[2]);
		if (hi < lo || hi > MAX_HOST_CORE) return null;
		for (let c = lo; c <= hi; c++) out.add(c);
	}
	return [...out].sort((a, b) => a - b);
}

/** A set written the way TrueNAS keeps it: sorted, runs joined ("0,1,2,3,8" becomes "0-3,8"). */
export function normalizeCpuset(text: string): string | null {
	const cores = parseCpuset(text);
	if (cores === null) return null;
	const runs: string[] = [];
	for (let i = 0; i < cores.length; ) {
		let j = i;
		while (j + 1 < cores.length && cores[j + 1]! === cores[j]! + 1) j++;
		runs.push(j > i ? `${cores[i]}-${cores[j]}` : String(cores[i]));
		i = j + 1;
	}
	return runs.join(',');
}

/** Why the host cores and the pinning choice can't go ahead (null: fine). `virtualCpus` is CPUs times cores times threads. */
export function pinProblem(cpuset: string, pin: boolean, virtualCpus: number, hostCores: number | null = null): string | null {
	const cores = parseCpuset(cpuset);
	if (cores === null) return 'Write the host cores as numbers and ranges, for example 0-3 or 2,4,6,8.';
	// TrueNAS takes a core that does not exist (it only fails when the machine starts), so the check is here.
	const last = cores[cores.length - 1];
	if (hostCores !== null && last !== undefined && last >= hostCores) return `This server has ${hostCores} cores, numbered 0 to ${hostCores - 1}, so core ${last} does not exist.`;
	if (pin && cores.length === 0) return 'To pin the virtual CPUs, say which host cores they go to.';
	if (pin && Number.isFinite(virtualCpus) && cores.length !== virtualCpus) return `Pinning gives each of the ${virtualCpus} virtual CPUs a core of its own, so list exactly ${virtualCpus} host core${virtualCpus === 1 ? '' : 's'} (you listed ${cores.length}).`;
	return null;
}

/** The settings that differ from what the VM has now, nothing else (so the call only names what changes). */
export function generalChanges(now: VmGeneral, next: VmGeneral): Partial<VmGeneral> {
	const out: Record<string, unknown> = {};
	for (const k of GENERAL_KEYS) if (now[k] !== next[k]) out[k] = next[k];
	return out as Partial<VmGeneral>;
}

/** The fields' names in words, for the audit target and the messages. */
export const GENERAL_LABEL: Record<keyof VmGeneral, string> = {
	name: 'name',
	description: 'description',
	vcpus: 'CPUs',
	cores: 'cores',
	threads: 'threads',
	memoryMiB: 'memory',
	bootloader: 'boot type',
	secureBoot: 'secure boot',
	tpm: 'TPM',
	cpuMode: 'CPU mode',
	time: 'clock',
	autostart: 'start at boot',
	shutdownTimeout: 'shutdown wait',
	cpuset: 'host cores',
	pinVcpus: 'CPU pinning'
};

// --- devices -------------------------------------------------------------------------------------------------------------------------------

/** The kinds Remora edits, adds and removes. PCI and USB devices are added and removed only (below); raw disks are left to TrueNAS. */
export const EDITABLE_KINDS = ['DISK', 'NIC', 'CDROM', 'DISPLAY'] as const;
export type EditableKind = (typeof EDITABLE_KINDS)[number];

export interface DisplaySettings {
	type: DisplayType;
	resolution: DisplayResolution;
	/** The address the display listens on. */
	bind: string;
	/** null: TrueNAS chooses. */
	port: number | null;
	web: boolean;
}

/** One device of a VM as the edit dialog needs it (read by the server; never a password or a MAC address). */
export interface EditDevice {
	id: number;
	kind: EditableKind | 'PCI' | 'USB' | 'OTHER';
	order: number;
	/** NIC: what it attaches to and its type. */
	attach?: string | null;
	nicType?: VmNicType | null;
	/** CD-ROM: the image. DISK: the volume's dataset name when it is a volume of this server, else the path. */
	path?: string | null;
	/** DISK: the controller. */
	diskBus?: VmDiskBus | null;
	/** DISK: the volume's name when the disk is a ZFS volume (what "also delete the volume" would delete). */
	zvol?: string | null;
	display?: DisplaySettings & { passwordSet: boolean };
	/** PCI: the host device (TrueNAS's identifier). USB: the vendor and product identifiers, the controller type and the host device path when it was given by path. */
	pci?: { device: string | null };
	usb?: { vendorId: string | null; productId: string | null; controller: string | null; device: string | null };
}

/** Everything the dialog needs about one VM, read fresh. */
export interface VmEditState {
	id: number;
	state: 'RUNNING' | 'STOPPED' | 'SUSPENDED' | 'ERROR' | 'UNKNOWN';
	general: VmGeneral;
	devices: EditDevice[];
	names: string[];
	host: { maxVcpus: number | null; availableMemory: number | null; supported: boolean; cores: number | null };
	nics: string[] | null;
	binds: string[] | null;
	/** The PCI and USB devices the host offers (each part null when TrueNAS could not say). */
	passthrough: Passthrough;
	/** Remora's own saved console password for this VM: saved, none, or nowhere to keep one. */
	consolePassword: 'saved' | 'none' | 'unavailable';
}

/** An address a display may listen on: an IPv4 or IPv6 literal. The server also checks it is one TrueNAS offers. */
export function bindProblem(bind: string): string | null {
	if (!bind) return 'Say which address the display listens on.';
	const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bind);
	if (v4) return v4.slice(1).every((p) => Number(p) <= 255) ? null : 'That is not a valid IPv4 address.';
	if (/^[0-9a-fA-F:]+$/.test(bind) && bind.includes(':') && bind.length <= 45) return null;
	return 'The address must be an IPv4 or IPv6 address (use 0.0.0.0 for every address).';
}

export function displayPortProblem(port: number | null): string | null {
	if (port === null) return null;
	if (!Number.isInteger(port) || port < 5900 || port > 65535) return 'The display port must be a whole number from 5900 to 65535, or left for TrueNAS to choose.';
	return null;
}

/** A display password: write-only, never stored by Remora. VNC only looks at the first 8 characters. */
export function displayPasswordProblem(pw: string): string | null {
	if (!pw) return 'Type the password.';
	if (pw.length > 63 || /[\0-\x1f\x7f]/.test(pw)) return 'The password can be up to 63 characters, without control characters.';
	return null;
}

export function displayProblems(d: DisplaySettings, passwordGiven: string | null): string[] {
	const out: string[] = [];
	if (!DISPLAY_TYPES.includes(d.type)) out.push('Pick VNC or SPICE.');
	if (!DISPLAY_RESOLUTIONS.includes(d.resolution)) out.push('Pick a resolution from the list.');
	const b = bindProblem(d.bind);
	if (b) out.push(b);
	const p = displayPortProblem(d.port);
	if (p) out.push(p);
	if (passwordGiven !== null) {
		const pw = displayPasswordProblem(passwordGiven);
		if (pw) out.push(pw);
	}
	return out;
}

/** A new CD-ROM or a swapped image: the same rule as creating a VM. */
export const imageProblem = isoPathProblem;

export const memoryMiBOf = (bytes: number): number => Math.round(bytes / MIB);

/** What an edit changes, in words (the audit target and the done message). */
export function describeChanges(c: Partial<VmGeneral>): string {
	const keys = Object.keys(c) as Array<keyof VmGeneral>;
	return keys.map((k) => GENERAL_LABEL[k]).join(', ');
}

// --- boot order ----------------------------------------------------------------------------------------------------------------------------

/** The devices a guest can start from: the order among these is the boot order. A display, a PCI or a USB device has an order number too but takes no part in booting. */
export const BOOT_KINDS = ['DISK', 'CDROM', 'NIC'] as const;
export const isBootKind = (kind: string): boolean => (BOOT_KINDS as readonly string[]).includes(kind);

export type MoveDirection = 'up' | 'down';

/** The order TrueNAS gives a device with none of its own, and where a renumbering starts when no device has a lower one. */
export const FIRST_ORDER = 1000;

/**
 * Moves one bootable device a step up (earlier) or down (later) among the bootable devices and says which order numbers must be written to make it so
 * (an empty list: it cannot move that way). `devices` are all the VM's devices; the sequence is by order number and then id, as TrueNAS lists them.
 * With every order number different the two devices simply exchange numbers (two writes). When some are equal (TrueNAS gives a CD-ROM and the first disk 1000 each,
 * and the sequence between equals is then only by id), a swap would change nothing or leave a tie, so the whole sequence is numbered afresh from the lowest number,
 * and only the devices whose number changes are written.
 */
export function moveInBootOrder(devices: ReadonlyArray<{ id: number; kind: string; order: number }>, id: number, direction: MoveDirection): Array<{ id: number; order: number }> {
	const seq = [...devices].sort((a, b) => a.order - b.order || a.id - b.id);
	const boot = seq.filter((d) => isBootKind(d.kind));
	const at = boot.findIndex((d) => d.id === id);
	if (at < 0) return [];
	const other = boot[direction === 'up' ? at - 1 : at + 1];
	if (!other) return [];
	const a = seq.findIndex((d) => d.id === id);
	const b = seq.findIndex((d) => d.id === other.id);
	const after = [...seq];
	[after[a], after[b]] = [after[b]!, after[a]!];
	const orders = seq.map((d) => d.order);
	if (new Set(orders).size === orders.length) {
		return [
			{ id: seq[a]!.id, order: seq[b]!.order },
			{ id: seq[b]!.id, order: seq[a]!.order }
		];
	}
	const base = Math.min(FIRST_ORDER, ...orders);
	const out: Array<{ id: number; order: number }> = [];
	after.forEach((d, i) => {
		if (d.order !== base + i) out.push({ id: d.id, order: base + i });
	});
	return out;
}

/** Whether a device may move that way (for the buttons). */
export function canMove(devices: ReadonlyArray<{ id: number; kind: string; order: number }>, id: number, direction: MoveDirection): boolean {
	return moveInBootOrder(devices, id, direction).length > 0;
}
