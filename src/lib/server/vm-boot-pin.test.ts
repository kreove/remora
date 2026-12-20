import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { parseVmEditInput, runVmEdit, toRawDevices, vmEditBlocked, type RawDevice, type VmEditContext, type VmEditInput } from './vm-edit.ts';
import { isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import { canMove, generalChanges, generalProblems, moveInBootOrder, normalizeCpuset, parseCpuset, pinProblem, type VmGeneral } from '../vm-edit.ts';
import { GIB } from '../vm-create.ts';
import type { VmRow } from '../vms.ts';
import { toVm } from './vms.ts';

const vm = (over: Partial<VmRow> = {}): VmRow => ({ id: 3, name: 'web', description: '', state: 'STOPPED', domainState: null, pid: null, vcpus: 2, cores: 1, threads: 1, memory: 2 * GIB, minMemory: null, memoryInUse: null, autostart: false, uefi: true, secureBoot: false, tpm: false, cpuMode: 'HOST-MODEL', cpuModel: null, machineType: null, shutdownTimeout: 90, cpuset: null, pinVcpus: false, time: 'LOCAL', hasDisplay: true, devices: [], ...over });
const dev = (id: number, order: number, attributes: Record<string, unknown>): RawDevice => ({ id, vm: 3, order, attributes });
const nic = dev(11, 1003, { dtype: 'NIC', type: 'VIRTIO', nic_attach: 'br0', mac: '00:a0:98:11:22:33' });
const cd = dev(12, 1000, { dtype: 'CDROM', path: '/mnt/tank/iso/a.iso' });
const display = dev(13, 1002, { dtype: 'DISPLAY', type: 'VNC', resolution: '1024x768', port: 5900, bind: '0.0.0.0', wait: false, password: '********' });
const disk = dev(14, 1001, { dtype: 'DISK', type: 'VIRTIO', path: '/dev/zvol/tank/vms/web_disk' });
const ctx = (over: Partial<VmEditContext> = {}): VmEditContext => ({
	vms: [vm()],
	host: { maxVcpus: 16, supported: true, cores: 8 },
	devices: [nic, cd, display, disk],
	nicChoices: ['br0'],
	bindChoices: ['0.0.0.0'],
	parent: null,
	target: null,
	volume: null,
	volumeUsedBy: [],
	volumeUnknown: [],
	...over
});

describe('host cores', () => {
	it('reads Linux’s list form', () => {
		expect(parseCpuset('')).toEqual([]);
		expect(parseCpuset(' 0-3,8 ')).toEqual([0, 1, 2, 3, 8]);
		expect(parseCpuset('2,2,1')).toEqual([1, 2]);
		for (const bad of ['a', '3-1', '1,,2', '-1', '1-', '0-9999', '1 2', '0x1']) expect(parseCpuset(bad), bad).toBeNull();
	});
	it('writes a set the way TrueNAS keeps it', () => {
		expect(normalizeCpuset('0,1,2,3,8')).toBe('0-3,8');
		expect(normalizeCpuset('8, 2-3 ,1')).toBe('1-3,8');
		expect(normalizeCpuset('')).toBe('');
		expect(normalizeCpuset('nope')).toBeNull();
	});
	it('pinning needs exactly as many cores as virtual CPUs', () => {
		expect(pinProblem('', false, 4)).toBeNull();
		expect(pinProblem('0-3', false, 2)).toBeNull();
		expect(pinProblem('0-3', true, 4)).toBeNull();
		expect(pinProblem('', true, 4)).toMatch(/which host cores/);
		expect(pinProblem('0-1', true, 4)).toMatch(/exactly 4 host cores \(you listed 2\)/);
		expect(pinProblem('0', true, 1)).toBeNull();
		expect(pinProblem('x', false, 1)).toMatch(/numbers and ranges/);
	});
	it('a core the server does not have is refused (TrueNAS would only fail at the start)', () => {
		expect(pinProblem('0-7', false, 2, 8)).toBeNull();
		expect(pinProblem('0-8', false, 2, 8)).toMatch(/8 cores, numbered 0 to 7, so core 8 does not exist/);
		expect(pinProblem('900-903', true, 4, 8)).toMatch(/does not exist/);
		expect(pinProblem('900', false, 2, null)).toBeNull();
	});
	const g: VmGeneral = { name: 'web', description: '', vcpus: 2, cores: 2, threads: 1, memoryMiB: 2048, bootloader: 'UEFI', secureBoot: false, tpm: false, cpuMode: 'HOST-MODEL', time: 'LOCAL', autostart: false, shutdownTimeout: 90, cpuset: '', pinVcpus: false };
	it('feeds the general rules and the diff', () => {
		expect(generalProblems({ ...g, cpuset: '0-3', pinVcpus: true }, 16)).toEqual([]);
		expect(generalProblems({ ...g, cpuset: '0-1', pinVcpus: true }, 16)[0]).toMatch(/exactly 4/);
		expect(generalChanges(g, { ...g, cpuset: '0-3' })).toEqual({ cpuset: '0-3' });
	});
	it('is read from the VM row', () => {
		const row = toVm({ id: 1, name: 'a', cpuset: '0-3', pin_vcpus: true, status: { state: 'STOPPED' } }, [], null)!;
		expect(row.cpuset).toBe('0-3');
		expect(row.pinVcpus).toBe(true);
		const none = toVm({ id: 1, name: 'a', cpuset: null, pin_vcpus: false, status: { state: 'STOPPED' } }, [], null)!;
		expect(none.cpuset).toBeNull();
	});
});

describe('moving in the boot order', () => {
	const d = (id: number, kind: string, order: number) => ({ id, kind, order });
	it('exchanges the numbers of two neighbours when all numbers differ', () => {
		const list = [d(1, 'CDROM', 1000), d(2, 'DISK', 1001), d(3, 'DISPLAY', 1002), d(4, 'NIC', 1003)];
		expect(moveInBootOrder(list, 2, 'up')).toEqual([{ id: 2, order: 1000 }, { id: 1, order: 1001 }]);
		expect(moveInBootOrder(list, 2, 'down')).toEqual([{ id: 2, order: 1003 }, { id: 4, order: 1001 }]);
	});
	it('skips devices that do not boot when picking the neighbour', () => {
		const list = [d(1, 'DISK', 1000), d(2, 'DISPLAY', 1001), d(3, 'NIC', 1002)];
		// the display sits between them, so the card swaps places with the disk, not with the display
		expect(moveInBootOrder(list, 3, 'up')).toEqual([{ id: 3, order: 1000 }, { id: 1, order: 1002 }]);
	});
	it('numbers the sequence afresh when TrueNAS gave two devices the same number', () => {
		// what a real VM has: two CD-ROMs at 1000, then the disk, the display and the card
		const list = [d(17, 'CDROM', 1000), d(20, 'CDROM', 1000), d(6, 'DISK', 1001), d(8, 'DISPLAY', 1002), d(7, 'NIC', 1003)];
		expect(moveInBootOrder(list, 20, 'up')).toEqual([{ id: 17, order: 1001 }, { id: 6, order: 1002 }, { id: 8, order: 1003 }, { id: 7, order: 1004 }]);
		const after = list.map((x) => ({ ...x, order: moveInBootOrder(list, 20, 'up').find((c) => c.id === x.id)?.order ?? x.order }));
		expect([...after].sort((a, b) => a.order - b.order).map((x) => x.id)).toEqual([20, 17, 6, 8, 7]);
	});
	it('cannot move past the ends or a device that does not boot', () => {
		const list = [d(1, 'DISK', 1000), d(2, 'DISPLAY', 1001), d(3, 'NIC', 1002)];
		expect(moveInBootOrder(list, 1, 'up')).toEqual([]);
		expect(moveInBootOrder(list, 3, 'down')).toEqual([]);
		expect(moveInBootOrder(list, 2, 'up')).toEqual([]);
		expect(moveInBootOrder(list, 99, 'up')).toEqual([]);
		expect(canMove(list, 3, 'up')).toBe(true);
		expect(canMove(list, 1, 'up')).toBe(false);
	});
});

describe('parsing', () => {
	it('device-move takes a device and a direction, nothing else', () => {
		expect(parseVmEditInput({ action: 'device-move', id: 3, deviceId: 12, direction: 'up' })).toEqual({ action: 'device-move', id: 3, deviceId: 12, direction: 'up' });
		expect(() => parseVmEditInput({ action: 'device-move', id: 3, deviceId: 12, direction: 'sideways' })).toThrow();
		expect(() => parseVmEditInput({ action: 'device-move', id: 3, deviceId: 12, direction: 'up', order: 5 })).toThrow();
		expect(() => parseVmEditInput({ action: 'device-move', id: 3, deviceId: 12, direction: 'up', change: {} })).toThrow();
		expect(() => parseVmEditInput({ action: 'device-move', id: 3, direction: 'up' })).toThrow();
	});
	it('vm-update takes the cores and the pinning flag, as text and a flag', () => {
		expect(parseVmEditInput({ action: 'vm-update', id: 3, changes: { cpuset: ' 0-3 ', pinVcpus: true } })).toEqual({ action: 'vm-update', id: 3, changes: { cpuset: '0-3', pinVcpus: true } });
		expect(() => parseVmEditInput({ action: 'vm-update', id: 3, changes: { cpuset: 4 } })).toThrow();
		expect(() => parseVmEditInput({ action: 'vm-update', id: 3, changes: { pinVcpus: 'yes' } })).toThrow();
		expect(() => parseVmEditInput({ action: 'vm-update', id: 3, changes: { nodeset: '0' } })).toThrow();
	});
	it('the device list is read with its order', () => {
		expect(toRawDevices([{ id: 1, vm: 3, order: 1000, attributes: { dtype: 'DISK' } }])[0]!.order).toBe(1000);
	});
});

describe('what is refused', () => {
	it('a move needs a bootable device with somewhere to go', () => {
		// boot order here: cd (1000), disk (1001), display (1002), nic (1003)
		const move = (deviceId: number, direction: 'up' | 'down'): VmEditInput => ({ action: 'device-move', id: 3, deviceId, direction });
		expect(vmEditBlocked(move(14, 'up'), ctx())).toBeNull();
		expect(vmEditBlocked(move(12, 'up'), ctx())).toMatch(/already first/);
		expect(vmEditBlocked(move(11, 'down'), ctx())).toMatch(/already last/);
		expect(vmEditBlocked(move(13, 'up'), ctx())).toMatch(/Only a disk, a CD-ROM or a network card/);
		expect(vmEditBlocked(move(99, 'up'), ctx())).toMatch(/gone/);
		expect(vmEditBlocked(move(14, 'up'), ctx({ devices: null }))).toMatch(/could not be read/);
	});
	it('a running machine can be reordered (it applies at the next start)', () => {
		expect(vmEditBlocked({ action: 'device-move', id: 3, deviceId: 14, direction: 'up' }, ctx({ vms: [vm({ state: 'RUNNING' })] }))).toBeNull();
	});
	it('pinning needs a core for each virtual CPU', () => {
		const up = (changes: Partial<VmGeneral>): VmEditInput => ({ action: 'vm-update', id: 3, changes });
		expect(vmEditBlocked(up({ cpuset: '0-1', pinVcpus: true }), ctx())).toBeNull();
		expect(vmEditBlocked(up({ cpuset: '0-3', pinVcpus: true }), ctx())).toMatch(/exactly 2/);
		expect(vmEditBlocked(up({ pinVcpus: true }), ctx())).toMatch(/which host cores/);
		expect(vmEditBlocked(up({ cpuset: 'x' }), ctx())).toMatch(/numbers and ranges/);
		expect(vmEditBlocked(up({ cpuset: '' }), ctx())).toMatch(/Nothing to change/);
		expect(vmEditBlocked(up({ cpuset: '6-9' }), ctx())).toMatch(/does not exist/);
		expect(vmEditBlocked(up({ cpuset: '0-1' }), ctx({ host: { maxVcpus: 16, supported: true, cores: null } }))).toMatch(/number of cores in this server could not be read/);
		expect(vmEditBlocked(up({ description: 'x' }), ctx({ host: { maxVcpus: 16, supported: true, cores: null } }))).toBeNull();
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
	const sent = () => server.calls.filter((c) => c.method.startsWith('vm.')).map((c) => [c.method, c.params]);
	const targets = () => audit.map((l) => JSON.parse(l.slice(8)).target as string).filter(Boolean);

	it('a move exchanges two order numbers and sends nothing else', async () => {
		const r = await runVmEdit(writer, actor, { action: 'device-move', id: 3, deviceId: 14, direction: 'up' }, ctx());
		expect(r).toEqual({ done: 'device-move', appliesAtNextStart: false });
		expect(sent()).toEqual([
			['vm.device.update', [14, { order: 1000 }]],
			['vm.device.update', [12, { order: 1001 }]]
		]);
		expect(targets().join('\n')).toMatch(/move the disk up in the boot order of virtual machine web \(the CD-ROM gets order number 1001\)/);
		expect(audit.join('\n')).not.toMatch(/00:a0:98|\/mnt\/tank/);
	});
	it('a move on a running machine says it applies at the next start', async () => {
		const r = await runVmEdit(writer, actor, { action: 'device-move', id: 3, deviceId: 11, direction: 'up' }, ctx({ vms: [vm({ state: 'RUNNING' })] }));
		expect(r.appliesAtNextStart).toBe(true);
	});
	it('a failed second write says the order may be in between', async () => {
		let n = 0;
		server.handlers.set('vm.device.update', () => {
			if (++n === 2) throw new Error('boom');
			return { id: 1 };
		});
		await expect(runVmEdit(writer, actor, { action: 'device-move', id: 3, deviceId: 14, direction: 'up' }, ctx())).rejects.toThrow(/1 of 2 order numbers were already changed/);
	});
	it('the host cores go as TrueNAS keeps them, an empty set as null', async () => {
		await runVmEdit(writer, actor, { action: 'vm-update', id: 3, changes: { cpuset: '1,0', pinVcpus: true } }, ctx());
		expect(sent()).toEqual([['vm.update', [3, { cpuset: '0-1', pin_vcpus: true }]]]);
		expect(targets().join('\n')).toMatch(/change virtual machine web \(host cores, CPU pinning\)/);
		server.calls.length = 0;
		await runVmEdit(writer, actor, { action: 'vm-update', id: 3, changes: { cpuset: '', pinVcpus: false } }, ctx({ vms: [vm({ cpuset: '0-1', pinVcpus: true })] }));
		expect(sent()).toEqual([['vm.update', [3, { cpuset: null, pin_vcpus: false }]]]);
	});
});
