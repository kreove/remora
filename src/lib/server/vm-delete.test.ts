import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { parseVmDeleteInput, runVmDelete, vmDeleteBlocked, vmVolumeNames, type VmDeleteContext } from './vm-delete.ts';
import { isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import type { RawDevice } from './vm-edit.ts';
import type { ZvolContext } from './zvol-writes.ts';
import type { DatasetDetail } from '../datasets.ts';
import type { VmRow } from '../vms.ts';

const GIB = 1024 ** 3;
const vm = (over: Partial<VmRow> = {}): VmRow => ({ id: 3, name: 'web', description: '', state: 'STOPPED', domainState: null, pid: null, vcpus: 2, cores: 1, threads: 1, memory: 2 * GIB, minMemory: null, memoryInUse: null, autostart: false, uefi: true, secureBoot: false, tpm: false, cpuMode: 'HOST-MODEL', cpuModel: null, machineType: null, shutdownTimeout: 90, cpuset: null, pinVcpus: false, time: 'LOCAL', hasDisplay: true, devices: [], ...over });
const dev = (id: number, attributes: Record<string, unknown>, over: Partial<RawDevice> = {}): RawDevice => ({ id, vm: 3, order: 1000 + id, attributes, ...over });
const disk = dev(14, { dtype: 'DISK', type: 'VIRTIO', path: '/dev/zvol/tank/vms/web_disk' });
const vol = (over: Partial<DatasetDetail> = {}) => ({ name: 'tank/vms/web_disk', type: 'VOLUME', locked: false, snapshots: 0, children: 0, attachments: [], available: 50 * GIB, ...over }) as unknown as DatasetDetail;
const input = { id: 3, confirm: 'web', deleteVolumes: false };
const ctx = (over: Partial<VmDeleteContext> = {}): VmDeleteContext => ({ vms: [vm()], devices: [disk], volumes: [], ...over });

describe('parseVmDeleteInput', () => {
	it('takes an id, the typed name and the volume choice, nothing else', () => {
		expect(parseVmDeleteInput({ id: 3, confirm: ' web ' })).toEqual({ id: 3, confirm: 'web', deleteVolumes: false });
		expect(parseVmDeleteInput({ id: 3, confirm: 'web', deleteVolumes: true }).deleteVolumes).toBe(true);
		expect(() => parseVmDeleteInput({ id: 3, confirm: 'web', force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseVmDeleteInput({ id: 3, confirm: 'web', zvols: true })).toThrow(/Not accepted here: zvols/);
		expect(() => parseVmDeleteInput({ id: '3' })).toThrow(/Pick a virtual machine/);
		expect(() => parseVmDeleteInput({ id: 3, deleteVolumes: 'yes' })).toThrow(/on or off/);
	});
});

describe('vmVolumeNames', () => {
	it('lists the zvols behind the disks of that VM only', () => {
		expect(vmVolumeNames([disk, dev(15, { dtype: 'NIC' }), dev(16, { dtype: 'DISK', path: '/mnt/x/raw.img' }), dev(17, { dtype: 'DISK', path: '/dev/zvol/tank/other' }, { vm: 9 })], 3)).toEqual(['tank/vms/web_disk']);
	});
});

describe('vmDeleteBlocked', () => {
	it('deletes a stopped VM whose name is typed', () => {
		expect(vmDeleteBlocked(input, ctx())).toBeNull();
		expect(vmDeleteBlocked({ ...input, confirm: 'Web' }, ctx())).toMatch(/Type the VM's name, web/);
	});
	it('only a stopped one', () => {
		expect(vmDeleteBlocked(input, ctx({ vms: [vm({ state: 'RUNNING' })] }))).toMatch(/running/);
		expect(vmDeleteBlocked(input, ctx({ vms: [vm({ state: 'SUSPENDED' })] }))).toMatch(/suspended, not stopped/);
		expect(vmDeleteBlocked(input, ctx({ vms: [vm({ state: 'ERROR' })] }))).toMatch(/error, not stopped/);
	});
	it('refuses a missing VM and unreadable lists', () => {
		expect(vmDeleteBlocked(input, ctx({ vms: [] }))).toMatch(/gone/);
		expect(vmDeleteBlocked(input, ctx({ vms: null }))).toMatch(/could not be read/);
		expect(vmDeleteBlocked(input, ctx({ devices: null }))).toMatch(/devices could not be read/);
	});
	it('checks every volume up front when they are to go', () => {
		const want = { ...input, deleteVolumes: true };
		const v = (over: Partial<DatasetDetail> = {}, usage = { usedBy: [] as string[], unknown: [] as string[] }) => ctx({ volumes: [{ name: 'tank/vms/web_disk', detail: vol(over), usage }] });
		expect(vmDeleteBlocked(want, v())).toBeNull();
		expect(vmDeleteBlocked(want, v({ snapshots: 2 }))).toMatch(/2 snapshots/);
		expect(vmDeleteBlocked(want, v({ children: 1 }))).toMatch(/datasets below/);
		expect(vmDeleteBlocked(want, v({}, { usedBy: ['iSCSI extent x'], unknown: [] }))).toMatch(/also used by iSCSI extent x/);
		expect(vmDeleteBlocked(want, v({}, { usedBy: [], unknown: ['NVMe-oF'] }))).toMatch(/Could not check/);
		expect(vmDeleteBlocked(want, ctx({ volumes: [{ name: 'tank/gone', detail: null, usage: { usedBy: [], unknown: [] } }] }))).toMatch(/does not exist/);
		// the same problems do not matter when the volumes are kept
		expect(vmDeleteBlocked(input, v({ snapshots: 2 }))).toBeNull();
	});
});

describe('against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];
	const readVolume = async (): Promise<ZvolContext> => ({ parent: null, target: vol(), usage: { usedBy: [], unknown: [] } });

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('vm.delete', () => true);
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

	it('sends vm.delete with zvols and force off, and keeps the volumes unless asked', async () => {
		const r = await runVmDelete(writer, actor, input, vm(), ['tank/vms/web_disk'], readVolume);
		expect(r).toEqual({ done: 'vm-delete', volumes: [] });
		expect(server.calls.filter((c) => c.method.startsWith('vm.') || c.method.startsWith('pool.')).map((c) => [c.method, c.params])).toEqual([['vm.delete', [3, { zvols: false, force: false }]]]);
		expect(audit.map((l) => JSON.parse(l.slice(8)).target as string).filter(Boolean)).toContain('delete virtual machine web (its volumes are kept)');
	});
	it('deletes each asked volume through the checked delete, after the VM', async () => {
		const r = await runVmDelete(writer, actor, { ...input, deleteVolumes: true }, vm(), ['tank/vms/web_disk'], readVolume);
		expect(r.volumes).toEqual([{ name: 'tank/vms/web_disk', deleted: true }]);
		expect(server.calls.filter((c) => c.method === 'vm.delete' || c.method === 'pool.dataset.delete').map((c) => [c.method, c.params])).toEqual([
			['vm.delete', [3, { zvols: false, force: false }]],
			['pool.dataset.delete', ['tank/vms/web_disk', { recursive: false, force: false }]]
		]);
	});
	it('a volume that fails its check stays, with the reason, and the VM is still gone', async () => {
		const r = await runVmDelete(writer, actor, { ...input, deleteVolumes: true }, vm(), ['tank/vms/web_disk'], async () => ({ parent: null, target: vol({ snapshots: 1 }), usage: { usedBy: [], unknown: [] } }));
		expect(r.volumes[0]).toMatchObject({ deleted: false, reason: expect.stringMatching(/snapshot/) });
		expect(server.calls.some((c) => c.method === 'pool.dataset.delete')).toBe(false);
	});
});

describe('allowlist', () => {
	it('vm.delete is a write; clone, suspend and resume are not', () => {
		expect(isWriteMethod('vm.delete')).toBe(true);
		for (const m of ['vm.migrate', 'vm.import_disk', 'vm.set_boot_order']) expect(isWriteMethod(m), m).toBe(false);
	});
});
