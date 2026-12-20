/**
 * The Virtual machines page (first draft, read-only): TrueNAS's own KVM virtual machines (`vm.*`), their state, CPU and memory, devices and the host's capacity.
 * Types and pure rules shared by the server's shaping and the page.
 */

export type VmState = 'RUNNING' | 'STOPPED' | 'SUSPENDED' | 'ERROR' | 'UNKNOWN';

export type VmDeviceKind = 'DISK' | 'RAW' | 'CDROM' | 'NIC' | 'DISPLAY' | 'PCI' | 'USB' | 'OTHER';

export interface VmDevice {
	id: number;
	kind: VmDeviceKind;
	/** Boot order (lower boots first). */
	order: number;
	/** What the device is, in a few words: the zvol or file, the bridge, the address. Never a password. */
	summary: string;
	/** The controller or card type (AHCI, VIRTIO, E1000), when it has one. */
	bus: string | null;
	bootable: boolean;
}

export interface VmRow {
	id: number;
	name: string;
	description: string;
	state: VmState;
	/** The hypervisor's own word for the state, e.g. `RUNNING`, `SHUTOFF`; null when TrueNAS gave none. */
	domainState: string | null;
	pid: number | null;
	vcpus: number;
	cores: number;
	threads: number;
	/** Memory the VM may use, bytes. */
	memory: number;
	/** The floor the VM's memory may shrink to (ballooning), bytes, or null when it can't. */
	minMemory: number | null;
	/** Memory the running VM uses now, bytes; null when stopped or unread. */
	memoryInUse: number | null;
	autostart: boolean;
	uefi: boolean;
	secureBoot: boolean;
	tpm: boolean;
	cpuMode: string;
	cpuModel: string | null;
	machineType: string | null;
	shutdownTimeout: number;
	/** Host cores the VM is limited to (Linux list form, "0-3"), or null for any core. */
	cpuset: string | null;
	/** Each virtual CPU is pinned to its own host core. */
	pinVcpus: boolean;
	/** The guest's clock: the host's time zone or UTC. */
	time: 'LOCAL' | 'UTC';
	/** Whether a display (VNC or SPICE) device exists. */
	hasDisplay: boolean;
	devices: VmDevice[];
}

export interface VmHost {
	/** Hardware virtualisation is on and usable. */
	supported: boolean;
	/** Why not, when it isn't. */
	unsupportedReason: string | null;
	/** Memory VMs can still be given, bytes (null when unread). */
	availableMemory: number | null;
	/** The most virtual CPUs one VM may have (null when unread). */
	maxVcpus: number | null;
	/** Logical CPUs of the server (the host cores a VM can be limited to are numbered 0 up to one less); null when unread. */
	cores: number | null;
}

export interface VmNote {
	tone: 'bad' | 'warn' | 'info';
	text: string;
	/** The VM it is about, when it is about one. */
	vm?: string;
}

export interface VmsResponse {
	vms: VmRow[] | null;
	host: VmHost;
	notes: VmNote[];
	problems: string[];
	readAt: number;
}

export const STATE_LABEL: Record<VmState, string> = { RUNNING: 'running', STOPPED: 'stopped', SUSPENDED: 'suspended', ERROR: 'error', UNKNOWN: 'unknown' };

export function vmState(raw: unknown): VmState {
	const s = typeof raw === 'string' ? raw.toUpperCase() : '';
	return s === 'RUNNING' || s === 'STOPPED' || s === 'SUSPENDED' || s === 'ERROR' ? s : 'UNKNOWN';
}

export const MIB = 1024 * 1024;

/** "4 vCPUs (2 cores x 2 threads)": sockets are not shown, TrueNAS derives them. */
export function cpuLabel(vm: Pick<VmRow, 'vcpus' | 'cores' | 'threads'>): string {
	const base = `${vm.vcpus} vCPU${vm.vcpus === 1 ? '' : 's'}`;
	return vm.threads > 1 || vm.cores !== vm.vcpus ? `${base} (${vm.cores} core${vm.cores === 1 ? '' : 's'} × ${vm.threads} thread${vm.threads === 1 ? '' : 's'})` : base;
}

/** What deserves a look, from what was read: no virtualisation, VMs that can't all fit, a VM left stopped that should start at boot, a display with no password. */
export function vmNotes(vms: readonly VmRow[], host: VmHost): VmNote[] {
	const notes: VmNote[] = [];
	if (!host.supported) {
		notes.push({ tone: vms.length ? 'bad' : 'info', text: `Hardware virtualisation is not available${host.unsupportedReason ? `: ${host.unsupportedReason}` : ''}. No virtual machine can run.` });
	}
	for (const vm of vms) {
		if (vm.state === 'ERROR') notes.push({ tone: 'bad', vm: vm.name, text: `${vm.name} is in an error state.` });
		if (vm.autostart && vm.state === 'STOPPED') notes.push({ tone: 'warn', vm: vm.name, text: `${vm.name} starts at boot but is stopped now.` });
		if (vm.state === 'RUNNING' && !vm.hasDisplay) notes.push({ tone: 'info', vm: vm.name, text: `${vm.name} has no display, so there is no console to look at.` });
		if (host.maxVcpus !== null && vm.vcpus > host.maxVcpus) notes.push({ tone: 'warn', vm: vm.name, text: `${vm.name} has ${vm.vcpus} vCPUs, more than the ${host.maxVcpus} this host supports.` });
	}
	if (host.availableMemory !== null) {
		const stoppedNeed = vms.filter((v) => v.state !== 'RUNNING' && v.autostart).reduce((n, v) => n + v.memory, 0);
		if (stoppedNeed > host.availableMemory) notes.push({ tone: 'warn', text: 'The virtual machines set to start at boot ask for more memory than is free now, so not all of them may start.' });
	}
	return notes;
}
