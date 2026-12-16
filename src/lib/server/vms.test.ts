import { describe, expect, it } from 'vitest';
import { VM_DEVICE_FIELDS, VM_FIELDS } from './queries.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { toDevice, toVms } from './vms.ts';

const raw = {
	id: 3, name: 'web01', description: 'front end', vcpus: 4, cores: 2, threads: 2, memory: 4096, min_memory: 2048, autostart: true, bootloader: 'UEFI', enable_secure_boot: true,
	trusted_platform_module: false, cpu_mode: 'HOST-MODEL', cpu_model: null, machine_type: 'q35', shutdown_timeout: 90, display_available: true,
	status: { state: 'RUNNING', pid: 4242, domain_state: 'RUNNING' }
};
const devices = [
	{ id: 12, vm: 3, order: 1002, attributes: { dtype: 'NIC', type: 'VIRTIO', nic_attach: 'br0', mac: '00:a0:98:11:22:33' } },
	{ id: 10, vm: 3, order: 1000, attributes: { dtype: 'DISK', type: 'VIRTIO', path: '/dev/zvol/tank/web01' } },
	{ id: 11, vm: 3, order: 1001, attributes: { dtype: 'DISPLAY', type: 'VNC', port: 5900, web: true, web_port: 5901, resolution: '1024x768', password: 'hunter2-secret', bind: '0.0.0.0' } },
	{ id: 13, vm: 9, order: 1000, attributes: { dtype: 'CDROM', path: '/mnt/tank/iso/debian.iso' } }
];
const facts = (o = {}) => ({ vms: [raw], devices, memoryInUse: new Map([[3, 3 * 1024 ** 3]]), supported: true, details: { supported: true, error: null }, availableMemory: 8 * 1024 ** 3, maxVcpus: 255, problems: [] as string[], now: 1, ...o });

describe('toVms', () => {
	it('shapes a running VM with its own devices in boot order', () => {
		const r = toVms(facts());
		expect(r.vms).toHaveLength(1);
		const vm = r.vms![0]!;
		expect(vm).toMatchObject({ id: 3, name: 'web01', state: 'RUNNING', pid: 4242, vcpus: 4, cores: 2, threads: 2, memory: 4096 * 1048576, minMemory: 2048 * 1048576, memoryInUse: 3 * 1024 ** 3, autostart: true, uefi: true, secureBoot: true, hasDisplay: true });
		expect(vm.devices.map((d) => [d.kind, d.summary])).toEqual([
			['DISK', 'zvol tank/web01'],
			['DISPLAY', '1024x768, port 5900, web 5901'],
			['NIC', 'on br0']
		]);
		expect(r.notes).toEqual([]);
	});
	it('never lets a display password, address or MAC out, even if TrueNAS sends them', () => {
		const out = JSON.stringify(toVms(facts()));
		for (const s of ['hunter2-secret', '0.0.0.0', '00:a0:98:11:22:33']) expect(out).not.toContain(s);
	});
	it('shows memory in use only for a running VM and tolerates an unreadable part', () => {
		const stopped = toVms(facts({ vms: [{ ...raw, status: { state: 'STOPPED', pid: null, domain_state: 'SHUTOFF' } }] })).vms![0]!;
		expect(stopped.memoryInUse).toBeNull();
		expect(stopped.state).toBe('STOPPED');
		const none = toVms(facts({ vms: null, devices: null, details: null, supported: null, availableMemory: null, maxVcpus: null, problems: ['Virtual machines: boom'] }));
		expect(none.vms).toBeNull();
		expect(none.host).toMatchObject({ supported: false, availableMemory: null, maxVcpus: null });
		expect(none.problems).toEqual(['Virtual machines: boom']);
	});
	it('reads the reason virtualisation is off', () => {
		const r = toVms(facts({ vms: [], details: { supported: false, error: 'Your CPU does not support KVM extensions.' } }));
		expect(r.host.unsupportedReason).toMatch(/KVM/);
		expect(r.notes[0]).toMatchObject({ tone: 'info' });
	});
	it('skips a row with no id or name', () => {
		expect(toVms(facts({ vms: [{ name: 'x' }, { id: 1 }, raw] })).vms).toHaveLength(1);
	});
});

describe('toDevice', () => {
	it('describes each kind in a few words', () => {
		const d = (attributes: object) => toDevice({ id: 1, vm: 1, order: 5, attributes })!;
		expect(d({ dtype: 'PCI', pptdev: 'pci_0000_01_00_0' }).summary).toBe('pci_0000_01_00_0');
		expect(d({ dtype: 'USB', device: null }).summary).toBe('a controller only');
		expect(d({ dtype: 'NIC' }).summary).toBe('not attached');
		expect(d({ dtype: 'DISK', create_zvol: true, zvol_name: 'tank/new' }).summary).toBe('tank/new');
		expect(d({ dtype: 'FOO' })).toMatchObject({ kind: 'OTHER' });
		expect(toDevice({ vm: 1 })).toBeNull();
	});
});

describe('what is asked for', () => {
	it('never selects a device list, a display password or the command line', () => {
		expect(VM_FIELDS as readonly string[]).not.toContain('devices');
		expect(VM_FIELDS as readonly string[]).not.toContain('command_line_args');
		expect(VM_DEVICE_FIELDS.some((f) => /password/.test(f))).toBe(false);
		expect(VM_DEVICE_FIELDS.every((f) => !f.startsWith('attributes.') || /^attributes\.[a-z_]+$/.test(f))).toBe(true);
	});
	it('lists reads only for the reads: nothing that suspends, changes, creates or opens a console (power is a write, see vm-writes.test.ts)', () => {
		for (const m of ['vm.query', 'vm.device.query', 'vm.supports_virtualization', 'vm.virtualization_details', 'vm.get_available_memory', 'vm.get_memory_usage', 'vm.maximum_supported_vcpus']) {
			expect(isReadMethod(m), m).toBe(true);
			expect(isWriteMethod(m), m).toBe(false);
		}
		for (const m of ['vm.suspend', 'vm.resume', 'vm.create', 'vm.update', 'vm.delete', 'vm.clone', 'vm.device.create', 'vm.device.update', 'vm.device.delete', 'vm.get_display_devices', 'vm.get_console', 'vm.get_display_web_uri', 'vm.log_file_download', 'vm.get_instance']) {
			expect(isReadMethod(m), m).toBe(false);
			expect(isWriteMethod(m), m).toBe(false);
		}
	});
});
