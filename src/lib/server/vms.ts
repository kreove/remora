/**
 * Turns TrueNAS's virtual machines, their devices and the host's capacity into what the Virtual machines page shows (`lib/vms.ts`). Read defensively: a missing field is a
 * missing value. **No device's password ever goes on** (the queries do not ask for it, and nothing here reads `password`). The display's address and port are read for the console only (`toDisplays`), on the server.
 */
import type { DisplayInfo } from '../vm-console.ts';
import { MIB, vmNotes, vmState, type VmDevice, type VmDeviceKind, type VmHost, type VmRow, type VmsResponse } from '../vms.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const KINDS: Record<string, VmDeviceKind> = { DISK: 'DISK', RAW: 'RAW', CDROM: 'CDROM', NIC: 'NIC', DISPLAY: 'DISPLAY', PCI: 'PCI', USB: 'USB' };

/** `/dev/zvol/tank/vm1` and `/mnt/tank/iso/x.iso` read better without the prefix TrueNAS adds to a zvol. */
export const prettyPath = (p: string): string => p.replace(/^\/dev\/zvol\//, 'zvol ');

/** The display devices in a `vm.device.query` answer, for the console: type, port and the address it listens on (never a password: it is not selected). */
export function toDisplays(rows: unknown): DisplayInfo[] {
	const out: DisplayInfo[] = [];
	for (const raw of Array.isArray(rows) ? rows : []) {
		const a = obj(obj(raw).attributes);
		if (a.dtype !== 'DISPLAY') continue;
		out.push({ type: text(a.type) ?? 'SPICE', port: num(a.port), bind: text(a.bind) ?? '127.0.0.1' });
	}
	return out;
}

export function toDevice(raw: unknown): VmDevice | null {
	const r = obj(raw);
	const a = obj(r.attributes);
	const id = num(r.id);
	if (id === null) return null;
	const kind = KINDS[String(a.dtype)] ?? 'OTHER';
	let summary = '';
	let bus: string | null = text(a.type);
	switch (kind) {
		case 'DISK':
			summary = text(a.path) ? prettyPath(text(a.path)!) : (text(a.zvol_name) ?? 'a new volume');
			break;
		case 'RAW':
		case 'CDROM':
			summary = text(a.path) ?? '–';
			if (kind === 'CDROM') bus = null;
			break;
		case 'NIC':
			summary = text(a.nic_attach) ? `on ${text(a.nic_attach)}` : 'not attached';
			break;
		case 'DISPLAY': {
			const port = num(a.port);
			summary = [text(a.resolution), port !== null ? `port ${port}` : 'port chosen by TrueNAS', a.web === true ? `web ${num(a.web_port) ?? 'on'}` : ''].filter(Boolean).join(', ');
			break;
		}
		case 'PCI':
			summary = text(a.pptdev) ?? '–';
			bus = null;
			break;
		case 'USB':
			summary = text(a.device) ?? 'a controller only';
			break;
		default:
			summary = String(a.dtype ?? 'unknown');
	}
	return { id, kind, order: num(r.order) ?? 1000, summary, bus, bootable: a.boot === true };
}

export function toVm(raw: unknown, devices: VmDevice[], memoryInUse: number | null): VmRow | null {
	const r = obj(raw);
	const id = num(r.id);
	const name = text(r.name);
	if (id === null || !name) return null;
	const st = obj(r.status);
	const state = vmState(st.state);
	const min = num(r.min_memory);
	return {
		id,
		name,
		description: text(r.description) ?? '',
		state,
		domainState: text(st.domain_state),
		pid: num(st.pid),
		vcpus: num(r.vcpus) ?? 1,
		cores: num(r.cores) ?? 1,
		threads: num(r.threads) ?? 1,
		memory: (num(r.memory) ?? 0) * MIB,
		minMemory: min === null || min === 0 ? null : min * MIB,
		memoryInUse: state === 'RUNNING' ? memoryInUse : null,
		autostart: r.autostart === true,
		uefi: r.bootloader !== 'UEFI_CSM',
		secureBoot: r.enable_secure_boot === true,
		tpm: r.trusted_platform_module === true,
		cpuMode: text(r.cpu_mode) ?? 'CUSTOM',
		cpuModel: text(r.cpu_model),
		machineType: text(r.machine_type),
		shutdownTimeout: num(r.shutdown_timeout) ?? 90,
		cpuset: text(r.cpuset),
		pinVcpus: r.pin_vcpus === true,
		time: r.time === 'UTC' ? 'UTC' : 'LOCAL',
		hasDisplay: r.display_available === true || devices.some((d) => d.kind === 'DISPLAY'),
		devices: devices.sort((a, b) => a.order - b.order || a.id - b.id)
	};
}

export function toVms(facts: { vms: unknown; devices: unknown; memoryInUse: Map<number, number>; supported: unknown; details: unknown; availableMemory: unknown; maxVcpus: unknown; hostCores?: unknown; problems: string[]; now: number }): VmsResponse {
	const byVm = new Map<number, VmDevice[]>();
	for (const raw of arr(facts.devices)) {
		const d = toDevice(raw);
		const vm = num(obj(raw).vm);
		if (d && vm !== null) byVm.set(vm, [...(byVm.get(vm) ?? []), d]);
	}
	const details = obj(facts.details);
	const supported = typeof details.supported === 'boolean' ? details.supported : facts.supported === true;
	const host: VmHost = { supported, unsupportedReason: supported ? null : text(details.error), availableMemory: num(facts.availableMemory), maxVcpus: num(facts.maxVcpus), cores: num(facts.hostCores) };
	const vms = facts.vms === null ? null : arr(facts.vms).flatMap((raw) => {
		const id = num(obj(raw).id);
		const row = toVm(raw, id === null ? [] : (byVm.get(id) ?? []), id === null ? null : (facts.memoryInUse.get(id) ?? null));
		return row ? [row] : [];
	});
	return { vms, host, notes: vmNotes(vms ?? [], host), problems: facts.problems, readAt: facts.now };
}
