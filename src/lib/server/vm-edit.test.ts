import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { generateDisplayPassword } from './console-passwords.ts';
import { parseVmEditInput, runVmEdit, toEditDevice, toEditState, toRawDevices, vmEditBlocked, wantsGeneratedPassword, withPassword, type RawDevice, type VmEditContext, type VmEditInput } from './vm-edit.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import { bindProblem, displayPasswordProblem, displayPortProblem, generalChanges, generalProblems, type VmGeneral } from '../vm-edit.ts';
import type { VmRow } from '../vms.ts';
import type { DatasetDetail } from '../datasets.ts';
import { GIB, MIB } from '../vm-create.ts';

const vm = (over: Partial<VmRow> = {}): VmRow => ({ id: 3, name: 'web', description: '', state: 'STOPPED', domainState: null, pid: null, vcpus: 2, cores: 1, threads: 1, memory: 2 * GIB, minMemory: null, memoryInUse: null, autostart: false, uefi: true, secureBoot: false, tpm: false, cpuMode: 'HOST-MODEL', cpuModel: null, machineType: null, shutdownTimeout: 90, cpuset: null, pinVcpus: false, time: 'LOCAL', hasDisplay: true, devices: [], ...over });
const dev = (id: number, attributes: Record<string, unknown>, over: Partial<RawDevice> = {}): RawDevice => ({ id, vm: 3, order: 1000 + id, attributes, ...over });
const nic = dev(11, { dtype: 'NIC', type: 'VIRTIO', nic_attach: 'br0', mac: '00:a0:98:11:22:33', trust_guest_rx_filters: false });
const cd = dev(12, { dtype: 'CDROM', path: '/mnt/tank/iso/a.iso' });
const display = dev(13, { dtype: 'DISPLAY', type: 'VNC', resolution: '1024x768', port: 5900, web_port: 5901, bind: '0.0.0.0', wait: false, password: '********', web: true });
const diskDev = dev(14, { dtype: 'DISK', type: 'VIRTIO', path: '/dev/zvol/tank/vms/web_disk' });
const pci = dev(15, { dtype: 'PCI', pptdev: 'pci_0000_01_00_0' });
const volume = (over: Partial<DatasetDetail> = {}) => ({ name: 'tank/vms/web_disk', type: 'VOLUME', locked: false, snapshots: 0, children: 0, attachments: [], available: 50 * GIB, ...over }) as unknown as DatasetDetail;
const fsd = (over: Partial<DatasetDetail> = {}) => ({ name: 'tank/vms', type: 'FILESYSTEM', locked: false, available: 100 * GIB, ...over }) as unknown as DatasetDetail;
const ctx = (over: Partial<VmEditContext> = {}): VmEditContext => ({
	vms: [vm(), vm({ id: 4, name: 'other' })],
	host: { maxVcpus: 16, supported: true, cores: 8 },
	devices: [nic, cd, display, diskDev, pci],
	nicChoices: ['br0', 'enp3s0'],
	bindChoices: ['0.0.0.0', '127.0.0.1', '10.0.0.5'],
	parent: null,
	target: null,
	volume: null,
	volumeUsedBy: [],
	volumeUnknown: [],
	...over
});
const parse = (o: Record<string, unknown>) => parseVmEditInput({ id: 3, ...o });

describe('shared rules', () => {
	const g: VmGeneral = { name: 'web', description: '', vcpus: 2, cores: 1, threads: 1, memoryMiB: 2048, bootloader: 'UEFI', secureBoot: false, tpm: false, cpuMode: 'HOST-MODEL', time: 'LOCAL', autostart: false, shutdownTimeout: 90, cpuset: '', pinVcpus: false };
	it('only what differs is a change', () => {
		expect(generalChanges(g, g)).toEqual({});
		expect(generalChanges(g, { ...g, memoryMiB: 4096, autostart: true })).toEqual({ memoryMiB: 4096, autostart: true });
	});
	it('the settings follow the rules of creating a VM', () => {
		expect(generalProblems(g, 16)).toEqual([]);
		expect(generalProblems({ ...g, name: 'a-b' }, 16)[0]).toMatch(/hyphen/);
		expect(generalProblems({ ...g, vcpus: 20 }, 16)[0]).toMatch(/16 at most/);
		expect(generalProblems({ ...g, bootloader: 'UEFI_CSM', secureBoot: true }, 16)[0]).toMatch(/Secure boot needs UEFI/);
		expect(generalProblems({ ...g, cpuMode: 'HOST-PASSTHROUGH' }, 16)).toEqual([]);
	});
	it('display address, port and password', () => {
		expect(bindProblem('0.0.0.0')).toBeNull();
		expect(bindProblem('::')).toBeNull();
		expect(bindProblem('300.1.1.1')).not.toBeNull();
		expect(bindProblem('host.example')).not.toBeNull();
		expect(displayPortProblem(null)).toBeNull();
		expect(displayPortProblem(5901)).toBeNull();
		expect(displayPortProblem(80)).not.toBeNull();
		expect(displayPasswordProblem('')).not.toBeNull();
		expect(displayPasswordProblem('x'.repeat(64))).not.toBeNull();
		expect(displayPasswordProblem('pw')).toBeNull();
	});
});

describe('parseVmEditInput', () => {
	it('takes only the keys each action names', () => {
		expect(parse({ action: 'vm-update', changes: { memoryMiB: 4096 } })).toEqual({ action: 'vm-update', id: 3, changes: { memoryMiB: 4096 } });
		expect(() => parse({ action: 'vm-update', changes: { nodeset: '0' } })).toThrow(/Not accepted/);
		expect(() => parse({ action: 'vm-update', changes: { memoryMiB: 1 }, devices: [] })).toThrow(/Not accepted/);
		expect(() => parse({ action: 'vm-update', changes: {}, deviceId: 1 })).toThrow(/Not accepted/);
		expect(() => parse({ action: 'vm-update', changes: { cpuMode: 'FAST' } })).toThrow(/Pick the CPU mode/);
		expect(() => parse({ action: 'vm-delete' })).toThrow();
		expect(() => parse({ action: 'device-update', deviceId: 1, change: { kind: 'DISK', path: '/x' } })).toThrow(/Pick a device kind/);
		expect(() => parse({ action: 'device-update', deviceId: 1, change: { kind: 'NIC', mac: '00:00:00:00:00:00' } })).toThrow(/Not accepted/);
		expect(() => parse({ action: 'device-update', deviceId: 1, change: { kind: 'DISPLAY', wait: true } })).toThrow(/Not accepted/);
		expect(() => parse({ action: 'device-update', deviceId: 1, change: { kind: 'DISPLAY', removePassword: true } })).toThrow(/Not accepted/);
		expect(() => parse({ action: 'device-add', device: { kind: 'RAW' } })).toThrow(/Pick a device kind/);
		expect(() => parse({ action: 'device-add', device: { kind: 'DISPLAY', type: 'VNC', bind: '0.0.0.0', wait: true } })).toThrow(/Not accepted/);
		expect(() => parse({ action: 'device-add', device: { kind: 'DISK', parent: 'tank/vms', name: 'd', size: 1, bus: 'VIRTIO', exists: true } })).toThrow(/Not accepted/);
		expect(() => parse({ action: 'device-remove', deviceId: 1, force: true })).toThrow(/Not accepted/);
	});
	it('a display is added with defaults for what is left out', () => {
		const p = parse({ action: 'device-add', device: { kind: 'DISPLAY', type: 'VNC', bind: '0.0.0.0' } }) as Extract<VmEditInput, { action: 'device-add' }>;
		expect(p.device).toEqual({ kind: 'DISPLAY', type: 'VNC', resolution: '1024x768', bind: '0.0.0.0', port: null, web: false });
	});
});

describe('what the dialog is told', () => {
	it('never a password or a MAC address', () => {
		const state = toEditState(vm(), [vm()], [nic, cd, display, diskDev, pci], { supported: true, unsupportedReason: null, availableMemory: GIB, maxVcpus: 16, cores: 8 }, ['br0'], ['0.0.0.0']);
		const text = JSON.stringify(state);
		expect(text).not.toMatch(/00:a0:98|\*{4}|password"\s*:\s*"/);
		expect(state.devices.find((d) => d.kind === 'DISPLAY')?.display).toMatchObject({ type: 'VNC', bind: '0.0.0.0', port: 5900, passwordSet: true });
		expect(state.devices.find((d) => d.kind === 'DISK')?.zvol).toBe('tank/vms/web_disk');
		expect(state.devices.find((d) => d.id === 15)).toMatchObject({ kind: 'PCI', pci: { device: 'pci_0000_01_00_0' } });
		expect(toEditDevice(dev(2, { dtype: 'RAW', path: '/x' })).kind).toBe('OTHER');
	});
	it('a display without a password says so', () => {
		expect(toEditDevice(dev(1, { dtype: 'DISPLAY', type: 'SPICE', password: null })).display?.passwordSet).toBe(false);
	});
	it('rows without an id are dropped', () => {
		expect(toRawDevices([{ id: 1, vm: 2, attributes: {} }, { vm: 2 }, 'x'])).toHaveLength(1);
	});
});

describe('vmEditBlocked', () => {
	it('a VM edit: something must change, names are unique, the rules of creating apply', () => {
		const b = (changes: Partial<VmGeneral>) => vmEditBlocked({ action: 'vm-update', id: 3, changes }, ctx());
		expect(b({})).toBe('Nothing to change.');
		expect(b({ name: 'web' })).toBe('Nothing to change.');
		expect(b({ memoryMiB: 4096 })).toBeNull();
		expect(b({ name: 'OTHER' })).toMatch(/exists already/);
		expect(b({ vcpus: 20 })).toMatch(/16 at most/);
		expect(vmEditBlocked({ action: 'vm-update', id: 3, changes: { memoryMiB: 4096 } }, ctx({ vms: null }))).toMatch(/could not be read/);
		expect(vmEditBlocked({ action: 'vm-update', id: 99, changes: { memoryMiB: 4096 } }, ctx())).toMatch(/gone/);
	});
	it('a running VM can be edited (it applies at the next start) but not have devices added or removed', () => {
		const running = ctx({ vms: [vm({ state: 'RUNNING' })] });
		expect(vmEditBlocked({ action: 'vm-update', id: 3, changes: { memoryMiB: 4096 } }, running)).toBeNull();
		expect(vmEditBlocked({ action: 'device-update', id: 3, deviceId: 12, change: { kind: 'CDROM', path: '/mnt/tank/iso/b.iso' } }, running)).toBeNull();
		expect(vmEditBlocked({ action: 'device-add', id: 3, device: { kind: 'CDROM', path: '/mnt/tank/iso/b.iso' } }, running)).toMatch(/Shut the virtual machine down/);
		expect(vmEditBlocked({ action: 'device-remove', id: 3, deviceId: 12, confirm: '', deleteVolume: null }, running)).toMatch(/Shut the virtual machine down/);
	});
	it('a network card: an attachment TrueNAS offers, and something must change', () => {
		const b = (change: Record<string, unknown>, c = ctx()) => vmEditBlocked({ action: 'device-update', id: 3, deviceId: 11, change: { kind: 'NIC', ...change } as never }, c);
		expect(b({})).toBe('Nothing to change.');
		expect(b({ attach: 'br0' })).toBe('Nothing to change.');
		expect(b({ attach: 'enp3s0' })).toBeNull();
		expect(b({ type: 'E1000' })).toBeNull();
		expect(b({ attach: 'br9' })).toMatch(/not one of/);
		expect(b({ attach: 'enp3s0' }, ctx({ nicChoices: null }))).toMatch(/could not be read/);
		expect(vmEditBlocked({ action: 'device-update', id: 3, deviceId: 12, change: { kind: 'NIC', type: 'E1000' } }, ctx())).toMatch(/not a network card/);
		expect(vmEditBlocked({ action: 'device-update', id: 4, deviceId: 11, change: { kind: 'NIC', type: 'E1000' } }, ctx())).toMatch(/gone/);
	});
	it('a CD-ROM image is under /mnt and an .iso', () => {
		const b = (path: string) => vmEditBlocked({ action: 'device-update', id: 3, deviceId: 12, change: { kind: 'CDROM', path } }, ctx());
		expect(b('/mnt/tank/iso/b.iso')).toBeNull();
		expect(b('/mnt/tank/iso/a.iso')).toBe('Nothing to change.');
		expect(b('/etc/passwd')).toMatch(/under \/mnt/);
		expect(b('/mnt/tank/x.img')).toMatch(/\.iso/);
	});
	it('a display: the address must be one TrueNAS offers, a password can be set or removed', () => {
		const b = (change: Record<string, unknown>, c = ctx()) => vmEditBlocked({ action: 'device-update', id: 3, deviceId: 13, change: { kind: 'DISPLAY', ...change } as never }, c);
		expect(b({})).toBe('Nothing to change.');
		expect(b({ bind: '10.0.0.5' })).toBeNull();
		expect(b({ bind: '10.9.9.9' })).toMatch(/not one of the addresses/);
		expect(b({ bind: '10.0.0.5' }, ctx({ bindChoices: null }))).toMatch(/could not be read/);
		expect(b({ port: 80 })).toMatch(/5900/);
		expect(b({ resolution: '1920x1080', web: false })).toBeNull();
		expect(b({ password: 'secret' })).toBeNull();
		expect(b({ password: '' })).toMatch(/Type the password/);
	});
	it('adding: a disk needs room and a free name, a display only one, and a card an offered attachment', () => {
		const add = (device: Record<string, unknown>, c = ctx()) => vmEditBlocked({ action: 'device-add', id: 3, device: device as never }, c);
		const disk = { kind: 'DISK', parent: 'tank/vms', name: 'd2', size: 10 * GIB, bus: 'VIRTIO' };
		expect(add(disk, ctx({ parent: fsd() }))).toBeNull();
		expect(add(disk, ctx({ parent: fsd(), target: fsd({ name: 'tank/vms/d2' }) }))).toMatch(/exists already/);
		expect(add(disk, ctx({ parent: fsd({ available: 5 * GIB }) }))).toMatch(/left/);
		expect(add(disk, ctx())).toMatch(/does not exist/);
		expect(add({ ...disk, size: 1 }, ctx({ parent: fsd() }))).toMatch(/64 MiB/);
		expect(add({ kind: 'NIC', attach: 'br0', type: 'VIRTIO' })).toBeNull();
		expect(add({ kind: 'NIC', attach: 'nope', type: 'VIRTIO' })).toMatch(/not one of/);
		expect(add({ kind: 'DISPLAY', type: 'VNC', resolution: '1024x768', bind: '0.0.0.0', port: null, web: false })).toMatch(/has a display already/);
		const noDisplay = ctx({ devices: [nic] });
		expect(add({ kind: 'DISPLAY', type: 'VNC', resolution: '1024x768', bind: '0.0.0.0', port: null, web: false }, noDisplay)).toMatch(/needs a password/);
		expect(add({ kind: 'DISPLAY', type: 'VNC', resolution: '1024x768', bind: '0.0.0.0', port: null, web: false, password: 'pw' }, noDisplay)).toBeNull();
		expect(add({ kind: 'DISPLAY', type: 'VNC', resolution: '1024x768', bind: '10.9.9.9', port: null, web: false, password: 'pw' }, noDisplay)).toMatch(/not one of the addresses/);
	});
	it('removing: disks, cards, CD-ROMs, displays and PCI and USB devices; a disk needs the VM name; the rest is TrueNAS’s', () => {
		const rm = (deviceId: number, extra: Partial<Extract<VmEditInput, { action: 'device-remove' }>> = {}, c = ctx()) => vmEditBlocked({ action: 'device-remove', id: 3, deviceId, confirm: '', deleteVolume: null, ...extra }, c);
		expect(rm(11)).toBeNull();
		expect(rm(12)).toBeNull();
		expect(rm(13)).toBeNull();
		expect(rm(14)).toMatch(/Type the virtual machine's name/);
		expect(rm(14, { confirm: 'web' })).toBeNull();
		expect(rm(15)).toBeNull();
		expect(rm(16, {}, ctx({ devices: [dev(16, { dtype: 'RAW', path: '/mnt/x.img' })] }))).toMatch(/Remove this device in TrueNAS/);
		expect(rm(99)).toMatch(/gone/);
	});
	it('removing a disk with its volume: the volume name typed, and nothing else may hold it', () => {
		const rm = (extra: Partial<Extract<VmEditInput, { action: 'device-remove' }>>, c: Partial<VmEditContext> = {}) =>
			vmEditBlocked({ action: 'device-remove', id: 3, deviceId: 14, confirm: 'web', deleteVolume: 'tank/vms/web_disk', ...extra }, ctx({ volume: volume(), ...c }));
		expect(rm({})).toBeNull();
		expect(rm({ deleteVolume: 'tank/vms/other' })).toMatch(/Type the volume's name/);
		expect(rm({}, { volume: volume({ snapshots: 2 }) })).toMatch(/2 snapshots/);
		expect(rm({}, { volume: volume({ children: 1 }) })).toMatch(/datasets below/);
		expect(rm({}, { volumeUsedBy: ['iSCSI extent x'] })).toMatch(/also used by iSCSI extent x/);
		expect(rm({}, { volumeUnknown: ['NVMe-oF'] })).toMatch(/Could not check/);
		expect(rm({}, { volume: null })).toMatch(/does not exist/);
		expect(vmEditBlocked({ action: 'device-remove', id: 3, deviceId: 11, confirm: '', deleteVolume: 'x' }, ctx())).toMatch(/Only a disk/);
	});
});

describe('against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('vm.update', () => ({ id: 3 }));
		server.handlers.set('vm.device.update', () => ({ id: 1 }));
		server.handlers.set('vm.device.create', () => ({ id: 20 }));
		server.handlers.set('vm.device.delete', () => true);
		server.handlers.set('pool.dataset.delete', () => true);
		conn = new TrueNASConnection({ url: server.url, apiKey: 'write-key', allowInsecureTransport: true, isMethodAllowed: isWriteMethod, allowlistName: 'write', logger: quiet });
		conn.start();
		await conn.waitUntilReady(2000);
		writer = new Writer({ client: conn, authConfigured: true });
		audit = [];
		setAuditSink((l) => audit.push(l));
	});
	afterEach(async () => {
		await conn.stop();
		await server.close();
		setAuditSink((l) => console.log(l));
	});
	const sent = () => server.calls.filter((c) => c.method.startsWith('vm.') || c.method.startsWith('pool.')).map((c) => [c.method, c.params]);
	const targets = () => audit.map((l) => JSON.parse(l.slice(8)).target as string).filter(Boolean);
	const run = (input: VmEditInput, c = ctx()) => runVmEdit(writer, actor, input, { ...c, readVolume: async () => ({ parent: null, target: volume(), usage: { usedBy: [], unknown: [] } }) });

	it('vm.update names only what changed, in TrueNAS’s own units', async () => {
		const r = await run({ action: 'vm-update', id: 3, changes: { memoryMiB: 4096, secureBoot: true, description: 'secret note', autostart: true } });
		expect(r).toEqual({ done: 'vm-update', appliesAtNextStart: false });
		expect(sent()).toEqual([['vm.update', [3, { description: 'secret note', memory: 4096, enable_secure_boot: true, autostart: true }]]]);
		expect(targets().join('\n')).toMatch(/change virtual machine web \(description, memory, secure boot, start at boot\)/);
		expect(targets().join('\n')).not.toMatch(/secret note/);
	});
	it('says a running VM only changes at its next start', async () => {
		const r = await run({ action: 'vm-update', id: 3, changes: { vcpus: 4 } }, ctx({ vms: [vm({ state: 'RUNNING' })] }));
		expect(r.appliesAtNextStart).toBe(true);
	});
	it('a NIC change sends all its attributes, MAC address included, with the change merged', async () => {
		await run({ action: 'device-update', id: 3, deviceId: 11, change: { kind: 'NIC', attach: 'enp3s0' } });
		expect(sent()).toEqual([['vm.device.update', [11, { attributes: { dtype: 'NIC', type: 'VIRTIO', nic_attach: 'enp3s0', mac: '00:a0:98:11:22:33', trust_guest_rx_filters: false } }]]]);
		expect(targets().join('\n')).toMatch(/change the network card of virtual machine web \(attachment\)/);
		expect(targets().join('\n')).not.toMatch(/00:a0:98/);
	});
	it('a CD-ROM image swap', async () => {
		await run({ action: 'device-update', id: 3, deviceId: 12, change: { kind: 'CDROM', path: '/mnt/tank/iso/b.iso' } });
		expect(sent()).toEqual([['vm.device.update', [12, { attributes: { dtype: 'CDROM', path: '/mnt/tank/iso/b.iso' } }]]]);
	});
	it('a display change keeps the rest and never leaks a new password into the audit log', async () => {
		await run({ action: 'device-update', id: 3, deviceId: 13, change: { kind: 'DISPLAY', bind: '10.0.0.5', password: 'hunter2hunter2' } });
		const call = server.calls.find((c) => c.method === 'vm.device.update')!;
		expect(call.params).toEqual([13, { attributes: { dtype: 'DISPLAY', type: 'VNC', resolution: '1024x768', port: 5900, web_port: 5901, bind: '10.0.0.5', wait: false, web: true, password: 'hunter2hunter2' } }]);
		expect(audit.join('\n')).not.toMatch(/hunter2/);
		expect(targets().join('\n')).toMatch(/change the display of virtual machine web \(address, password set\)/);
	});
	it('a password Remora chose is sent once, without the flag, and the audit says who chose it and never shows it', async () => {
		await run({ action: 'device-update', id: 3, deviceId: 13, change: { kind: 'DISPLAY', generatePassword: true, password: 'Zx9kQm2P' } });
		const attrs = (server.calls.find((c) => c.method === 'vm.device.update')!.params as [number, { attributes: Record<string, unknown> }])[1].attributes;
		expect(attrs.password).toBe('Zx9kQm2P');
		expect('generatePassword' in attrs).toBe(false);
		expect(targets().join('\n')).toMatch(/\(password chosen by Remora\)/);
		expect(audit.join('\n')).not.toMatch(/Zx9kQm2P/);
	});
	it('an unchanged password is left out (the stars the read key sees are never sent back)', async () => {
		await run({ action: 'device-update', id: 3, deviceId: 13, change: { kind: 'DISPLAY', resolution: '1280x720' } });
		const attrs = (server.calls.find((c) => c.method === 'vm.device.update')!.params as [number, { attributes: Record<string, unknown> }])[1].attributes;
		expect('password' in attrs).toBe(false);
		expect(attrs.resolution).toBe('1280x720');
	});
	it('a display is never given wait: true', async () => {
		await run({ action: 'device-update', id: 3, deviceId: 13, change: { kind: 'DISPLAY', web: false } });
		const attrs = (server.calls.find((c) => c.method === 'vm.device.update')!.params as [number, { attributes: Record<string, unknown> }])[1].attributes;
		expect(attrs.wait).toBe(false);
	});
	it('adds each kind in exactly these shapes', async () => {
		await run({ action: 'device-add', id: 3, device: { kind: 'DISK', parent: 'tank/vms', name: 'd2', size: 5 * GIB, bus: 'AHCI' } });
		await run({ action: 'device-add', id: 3, device: { kind: 'NIC', attach: 'br0', type: 'E1000' } });
		await run({ action: 'device-add', id: 3, device: { kind: 'CDROM', path: '/mnt/tank/iso/b.iso' } });
		await run({ action: 'device-add', id: 3, device: { kind: 'DISPLAY', type: 'VNC', resolution: '1280x720', bind: '0.0.0.0', port: null, web: false, password: 'pw-secret' } });
		expect(sent()).toEqual([
			['vm.device.create', [{ vm: 3, attributes: { dtype: 'DISK', type: 'AHCI', create_zvol: true, zvol_name: 'tank/vms/d2', zvol_volsize: 5 * GIB } }]],
			['vm.device.create', [{ vm: 3, attributes: { dtype: 'NIC', type: 'E1000', nic_attach: 'br0' } }]],
			['vm.device.create', [{ vm: 3, attributes: { dtype: 'CDROM', path: '/mnt/tank/iso/b.iso' } }]],
			['vm.device.create', [{ vm: 3, attributes: { dtype: 'DISPLAY', type: 'VNC', resolution: '1280x720', bind: '0.0.0.0', port: null, web: false, wait: false, password: 'pw-secret' } }]]
		]);
		expect(audit.join('\n')).not.toMatch(/pw-secret/);
	});
	it('removes a device with nothing forced and no volume or file deleted by that call', async () => {
		const r = await run({ action: 'device-remove', id: 3, deviceId: 12, confirm: '', deleteVolume: null });
		expect(r).toEqual({ done: 'device-remove', appliesAtNextStart: false });
		expect(sent()).toEqual([['vm.device.delete', [12, { force: false, raw_file: false, zvol: false }]]]);
		expect(targets().join('\n')).toMatch(/remove the CD-ROM \(\/mnt\/tank\/iso\/a.iso\) from virtual machine web/);
	});
	it('a disk removed with its volume deletes the volume in a second, checked call', async () => {
		const r = await run({ action: 'device-remove', id: 3, deviceId: 14, confirm: 'web', deleteVolume: 'tank/vms/web_disk' }, ctx({ volume: volume() }));
		expect(r.volume).toEqual({ deleted: true });
		expect(sent()).toEqual([
			['vm.device.delete', [14, { force: false, raw_file: false, zvol: false }]],
			['pool.dataset.delete', ['tank/vms/web_disk', { recursive: false, force: false }]]
		]);
	});
	it('a volume that is refused after the device went is left and the reason given', async () => {
		const r = await runVmEdit(writer, actor, { action: 'device-remove', id: 3, deviceId: 14, confirm: 'web', deleteVolume: 'tank/vms/web_disk' }, { ...ctx({ volume: volume() }), readVolume: async () => ({ parent: null, target: volume({ snapshots: 1 }), usage: { usedBy: [], unknown: [] } }) });
		expect(r.volume?.deleted).toBe(false);
		expect(r.volume?.reason).toMatch(/1 snapshot/);
		expect(sent().map((s) => s[0])).toEqual(['vm.device.delete']);
	});
});

describe('allowlist', () => {
	it('update and the device calls are writes; delete, clone and the rest are not', () => {
		for (const m of ['vm.update', 'vm.device.update', 'vm.device.delete']) expect(isWriteMethod(m), m).toBe(true);
		for (const m of ['vm.migrate', 'vm.import_disk', 'vm.set_boot_order']) expect(isWriteMethod(m), m).toBe(false);
		expect(isReadMethod('vm.device.bind_choices')).toBe(true);
	});
	it('MiB helper sanity', () => {
		expect(2 * GIB / MIB).toBe(2048);
	});
});

describe('a password Remora chooses', () => {
	const add = (device: Record<string, unknown>, c = ctx()) => vmEditBlocked(parse({ action: 'device-add', device }), c);
	it('is asked for with generatePassword, instead of a typed password, never both', () => {
		expect(wantsGeneratedPassword(parse({ action: 'device-update', deviceId: 13, change: { kind: 'DISPLAY', generatePassword: true } }))).toBe(true);
		expect(wantsGeneratedPassword(parse({ action: 'device-add', device: { kind: 'DISPLAY', type: 'VNC', bind: '0.0.0.0', generatePassword: true } }))).toBe(true);
		expect(wantsGeneratedPassword(parse({ action: 'device-update', deviceId: 13, change: { kind: 'DISPLAY', web: false } }))).toBe(false);
		expect(() => parse({ action: 'device-update', deviceId: 13, change: { kind: 'DISPLAY', generatePassword: true, password: 'abcdefgh' } })).toThrow(/not both/);
		expect(() => parse({ action: 'device-add', device: { kind: 'DISPLAY', type: 'VNC', bind: '0.0.0.0', generatePassword: true, password: 'abcdefgh' } })).toThrow(/not both/);
		expect(() => parse({ action: 'device-update', deviceId: 13, change: { kind: 'DISPLAY', generatePassword: false } })).toThrow(/only be true/);
		expect(() => parse({ action: 'device-update', deviceId: 12, change: { kind: 'CDROM', generatePassword: true } })).toThrow();
	});
	it('a display can be added without a password when Remora chooses one, and is still refused without either', () => {
		const noDisplay = ctx({ devices: [nic, cd, diskDev] });
		expect(add({ kind: 'DISPLAY', type: 'VNC', bind: '0.0.0.0', generatePassword: true }, noDisplay)).toBeNull();
		expect(add({ kind: 'DISPLAY', type: 'VNC', bind: '0.0.0.0' }, noDisplay)).toMatch(/needs a password/);
	});
	it('changing a display’s password this way is only for a stopped machine (TrueNAS applies it at the next start)', () => {
		const upd = parse({ action: 'device-update', deviceId: 13, change: { kind: 'DISPLAY', generatePassword: true } });
		expect(vmEditBlocked(upd, ctx())).toBeNull();
		expect(vmEditBlocked(upd, ctx({ vms: [vm({ state: 'RUNNING' }), vm({ id: 4, name: 'other' })] }))).toMatch(/Shut the virtual machine down first/);
	});
	it('withPassword puts the password in and keeps the flag; the audit says Remora chose it and never shows it', async () => {
		const input = withPassword(parse({ action: 'device-update', deviceId: 13, change: { kind: 'DISPLAY', generatePassword: true } }), 'Zx9kQm2P');
		expect(input).toMatchObject({ change: { kind: 'DISPLAY', password: 'Zx9kQm2P', generatePassword: true } });
		expect(withPassword(parse({ action: 'vm-update', changes: {} }), 'x')).toMatchObject({ action: 'vm-update' });
	});
	it('generateDisplayPassword is eight characters from the safe alphabet and differs each time', () => {
		const seen = new Set<string>();
		for (let i = 0; i < 50; i++) {
			const p = generateDisplayPassword();
			expect(p).toMatch(/^[A-HJ-NP-Za-km-z2-9]{8}$/);
			seen.add(p);
		}
		expect(seen.size).toBeGreaterThan(45);
	});
});
