/**
 * Creating a virtual machine (user's OK 2026-12-16: "add create vm to remora"): the draft the form builds and the rules the form and the server share.
 * A VM is made with `vm.create` and then, one call each, a disk (a new volume), a network card and a CD-ROM. Nothing else is configurable here:
 * no CPU pinning, command-line arguments, firmware file, machine type, PCI, USB or raw-disk passthrough. A VNC display can be added (0.54.0): its password is
 * chosen by Remora and kept for the console, unless the person types one.
 */

export const VM_BOOTLOADERS = ['UEFI', 'UEFI_CSM'] as const;
export type VmBootloader = (typeof VM_BOOTLOADERS)[number];
export const VM_CPU_MODES = ['HOST-MODEL', 'CUSTOM'] as const;
export type VmCpuMode = (typeof VM_CPU_MODES)[number];
export const VM_TIMES = ['LOCAL', 'UTC'] as const;
export type VmTime = (typeof VM_TIMES)[number];
export const VM_DISK_BUSES = ['VIRTIO', 'AHCI'] as const;
export type VmDiskBus = (typeof VM_DISK_BUSES)[number];
export const VM_NIC_TYPES = ['VIRTIO', 'E1000'] as const;
export type VmNicType = (typeof VM_NIC_TYPES)[number];

export const MIB = 1024 * 1024;
export const GIB = 1024 * MIB;
export const MIN_VM_MEMORY_MIB = 64;
export const MIN_VM_DISK = 64 * MIB;

export interface VmDiskDraft {
	/** The filesystem (or pool) the new volume goes in. */
	parent: string;
	/** The volume's own name; the volume is `parent/name`. */
	name: string;
	/** Bytes. */
	size: number;
	bus: VmDiskBus;
}

/** A VNC display for the new VM. TrueNAS needs a password on every display. */
export interface VmDisplayDraft {
	resolution: string;
	/** The address it listens on (one TrueNAS offers). */
	bind: string;
	/** Blank: TrueNAS chooses. */
	port: number | null;
	/** null: Remora chooses a random one and keeps it for the console. */
	password: string | null;
	/** A typed password is also kept for the console (a Remora-chosen one always is). */
	remember: boolean;
}

export interface VmCreateDraft {
	name: string;
	description: string;
	vcpus: number;
	cores: number;
	threads: number;
	/** MiB. */
	memoryMiB: number;
	bootloader: VmBootloader;
	secureBoot: boolean;
	tpm: boolean;
	cpuMode: VmCpuMode;
	time: VmTime;
	autostart: boolean;
	shutdownTimeout: number;
	disk: VmDiskDraft | null;
	/** A host bridge or interface to attach a network card to. */
	nic: { attach: string; type: VmNicType } | null;
	/** The path of an installation image under /mnt. */
	cdrom: { path: string } | null;
	/** A VNC display (the console needs one). */
	display?: VmDisplayDraft | null;
}

/** TrueNAS refuses a hyphen (the user found this on file03); letters, digits and underscore are what it accepts. */
export function vmNameProblem(name: string): string | null {
	if (!name) return 'Give the virtual machine a name.';
	if (name.length > 63) return 'The name can be at most 63 characters.';
	if (!/^[A-Za-z0-9_]+$/.test(name)) return 'A name uses letters, digits and _ only (TrueNAS refuses a hyphen or a space).';
	return null;
}

/** Why an installation image path is not acceptable (null: fine). TrueNAS checks that the file exists. */
export function isoPathProblem(path: string): string | null {
	if (!path.startsWith('/mnt/')) return 'The image must be under /mnt/.';
	if (/[{}\0-\x1f]/.test(path) || path.split('/').includes('..')) return 'That path is not allowed.';
	if (path.length > 1024) return 'The path is too long.';
	if (!/\.iso$/i.test(path)) return 'The image must be an .iso file.';
	return null;
}

export const totalVcpus = (d: Pick<VmCreateDraft, 'vcpus' | 'cores' | 'threads'>) => d.vcpus * d.cores * d.threads;

/** What is wrong with the draft on its own, without asking TrueNAS anything (the form and the server both run this first). */
export function draftProblems(d: VmCreateDraft, maxVcpus: number | null): string[] {
	const out: string[] = [];
	const name = vmNameProblem(d.name);
	if (name) out.push(name);
	if (d.description.length > 200 || /[\0-\x08\x0b-\x1f]/.test(d.description)) out.push('The description can be up to 200 characters, without control characters.');
	for (const [label, n] of [['CPUs', d.vcpus], ['Cores', d.cores], ['Threads', d.threads]] as const) {
		if (!Number.isInteger(n) || n < 1 || n > 64) out.push(`${label} must be a whole number from 1 to 64.`);
	}
	const total = totalVcpus(d);
	if (Number.isFinite(total) && maxVcpus !== null && total > maxVcpus) out.push(`That is ${total} virtual CPUs; this server allows ${maxVcpus} at most.`);
	if (!Number.isInteger(d.memoryMiB) || d.memoryMiB < MIN_VM_MEMORY_MIB) out.push(`Memory must be a whole number of MiB, at least ${MIN_VM_MEMORY_MIB}.`);
	if (d.secureBoot && d.bootloader !== 'UEFI') out.push('Secure boot needs UEFI.');
	if (!Number.isInteger(d.shutdownTimeout) || d.shutdownTimeout < 5 || d.shutdownTimeout > 300) out.push('The shutdown wait must be 5 to 300 seconds.');
	if (d.disk) {
		if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(d.disk.name) || d.disk.name.length > 200) out.push('A volume name uses letters, digits and _ . : - only, and starts with a letter or digit.');
		if (!Number.isSafeInteger(d.disk.size) || d.disk.size < MIN_VM_DISK) out.push('The disk must be at least 64 MiB.');
		else if (d.disk.size % MIB !== 0) out.push('The disk size must be a whole number of MiB.');
	}
	if (d.nic && !d.nic.attach) out.push('Pick what the network card attaches to.');
	if (d.cdrom) {
		const p = isoPathProblem(d.cdrom.path);
		if (p) out.push(p);
	}
	return out;
}

/** The numbers a VM is made with, in words (also the audit target). */
export function describeDraft(d: VmCreateDraft): string {
	const cpus = totalVcpus(d);
	return `${cpus} vCPU${cpus === 1 ? '' : 's'}, ${d.memoryMiB >= 1024 && d.memoryMiB % 1024 === 0 ? `${d.memoryMiB / 1024} GiB` : `${d.memoryMiB} MiB`}, ${d.bootloader === 'UEFI' ? 'UEFI' : 'legacy BIOS'}`;
}
