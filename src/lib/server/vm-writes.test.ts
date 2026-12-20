import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { parseVmActionInput, runVmAction, vmActionBlocked } from './vm-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import type { VmRow } from '../vms.ts';

const GIB = 1024 ** 3;
const vm = (over: Partial<VmRow> = {}): VmRow => ({ id: 3, name: 'test vm', description: '', state: 'STOPPED', domainState: null, pid: null, vcpus: 1, cores: 1, threads: 1, memory: 512 * 1024 ** 2, minMemory: null, memoryInUse: null, autostart: false, uefi: true, secureBoot: false, tpm: false, cpuMode: 'CUSTOM', cpuModel: null, machineType: null, shutdownTimeout: 90, cpuset: null, pinVcpus: false, time: 'LOCAL', hasDisplay: false, devices: [], ...over });
const host = { supported: true, availableMemory: 8 * GIB };
const start = { action: 'vm-start', id: 3, confirm: '' } as const;
const stop = { action: 'vm-stop', id: 3, confirm: 'test vm' } as const;

describe('parseVmActionInput', () => {
	it('takes an action, an id and an optional confirmation, nothing else', () => {
		expect(parseVmActionInput({ action: 'vm-start', id: 3 })).toEqual({ action: 'vm-start', id: 3, confirm: '' });
		expect(parseVmActionInput({ action: 'vm-poweroff', id: 3, confirm: ' test vm ' })).toEqual({ action: 'vm-poweroff', id: 3, confirm: 'test vm' });
		expect(() => parseVmActionInput({ action: 'vm-start', id: 3, overcommit: true })).toThrow(/Not accepted here: overcommit/);
		expect(() => parseVmActionInput({ action: 'vm-stop', id: 3, force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseVmActionInput({ action: 'vm-delete', id: 3 })).toThrow(/Unknown virtual machine action/);
		expect(() => parseVmActionInput({ action: 'vm-start', id: '3' })).toThrow(/Pick a virtual machine/);
		expect(() => parseVmActionInput({ action: 'vm-start', id: 3, confirm: 4 })).toThrow(/must be text/);
	});
});

describe('vmActionBlocked', () => {
	it('starts a stopped VM that fits in the free memory, with no typed name', () => {
		expect(vmActionBlocked(start, [vm()], host)).toBeNull();
		expect(vmActionBlocked(start, [vm({ state: 'RUNNING' })], host)).toMatch(/running already/);
		expect(vmActionBlocked(start, [vm({ state: 'ERROR' })], host)).toMatch(/error, not stopped/);
		expect(vmActionBlocked(start, [vm({ memory: 16 * GIB })], host)).toMatch(/never starts a VM by overcommitting/);
		expect(vmActionBlocked(start, [vm({ memory: 16 * GIB })], { supported: true, availableMemory: null })).toBeNull();
		expect(vmActionBlocked(start, [vm()], { supported: false, availableMemory: null })).toMatch(/cannot run virtual machines/);
	});
	it('stops, restarts and powers off only a running VM, with its name typed', () => {
		for (const action of ['vm-stop', 'vm-restart', 'vm-poweroff'] as const) {
			const input = { action, id: 3, confirm: 'test vm' };
			expect(vmActionBlocked(input, [vm({ state: 'RUNNING' })], host), action).toBeNull();
			expect(vmActionBlocked({ ...input, confirm: 'other' }, [vm({ state: 'RUNNING' })], host), action).toMatch(/Type the VM's name, test vm/);
			expect(vmActionBlocked(input, [vm()], host), action).toMatch(/stopped already/);
			expect(vmActionBlocked(input, [vm({ state: 'SUSPENDED' })], host), action).toMatch(/suspended, not running/);
		}
	});
	it('suspends only a running VM (name typed) and resumes only a suspended one (no typed name)', () => {
		const suspend = { action: 'vm-suspend', id: 3, confirm: 'test vm' } as const;
		expect(vmActionBlocked(suspend, [vm({ state: 'RUNNING' })], host)).toBeNull();
		expect(vmActionBlocked({ ...suspend, confirm: '' }, [vm({ state: 'RUNNING' })], host)).toMatch(/Type the VM's name/);
		expect(vmActionBlocked(suspend, [vm()], host)).toMatch(/stopped already/);
		expect(vmActionBlocked(suspend, [vm({ state: 'SUSPENDED' })], host)).toMatch(/suspended, not running/);
		const resume = { action: 'vm-resume', id: 3, confirm: '' } as const;
		expect(vmActionBlocked(resume, [vm({ state: 'SUSPENDED' })], host)).toBeNull();
		expect(vmActionBlocked(resume, [vm({ state: 'RUNNING' })], host)).toMatch(/running, not suspended/);
		expect(vmActionBlocked(resume, [vm()], host)).toMatch(/stopped, not suspended/);
	});
	it('refuses a missing VM and an unreadable list', () => {
		expect(vmActionBlocked(stop, [], host)).toMatch(/gone/);
		expect(vmActionBlocked(stop, null, host)).toMatch(/could not be read/);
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
		server.handlers.set('vm.start', () => null);
		server.handlers.set('vm.poweroff', () => null);
		server.handlers.set('vm.suspend', () => null);
		server.handlers.set('vm.resume', () => null);
		server.handlers.set('vm.stop', () => 501);
		server.handlers.set('vm.restart', () => 502);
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

	it('sends exactly the safe options for each action and audits the VM name', async () => {
		const v = { name: 'test vm' };
		expect(await runVmAction(writer, actor, start, v)).toBeNull();
		expect(await runVmAction(writer, actor, stop, v)).toBe(501);
		expect(await runVmAction(writer, actor, { ...stop, action: 'vm-restart' }, v)).toBe(502);
		expect(await runVmAction(writer, actor, { ...stop, action: 'vm-poweroff' }, v)).toBeNull();
		expect(await runVmAction(writer, actor, { ...stop, action: 'vm-suspend' }, v)).toBeNull();
		expect(await runVmAction(writer, actor, { ...stop, action: 'vm-resume' }, v)).toBeNull();
		const sent = server.calls.filter((c) => c.method.startsWith('vm.')).map((c) => [c.method, c.params]);
		expect(sent).toEqual([
			['vm.start', [3, { overcommit: false }]],
			['vm.stop', [3, { force: false, force_after_timeout: false }]],
			['vm.restart', [3]],
			['vm.poweroff', [3]],
			['vm.suspend', [3]],
			['vm.resume', [3]]
		]);
		const targets = audit.map((l) => JSON.parse(l.slice(8)).target);
		expect(targets).toContain('start virtual machine test vm');
		expect(targets).toContain('power off virtual machine test vm (no shutdown)');
	});
});

describe('allowlist', () => {
	it('lists the power, suspend and resume calls as writes, and nothing else about VMs', () => {
		for (const m of ['vm.start', 'vm.stop', 'vm.restart', 'vm.poweroff', 'vm.suspend', 'vm.resume']) {
			expect(isWriteMethod(m), m).toBe(true);
			expect(isReadMethod(m), m).toBe(false);
		}
		for (const m of ['vm.migrate', 'vm.import_disk', 'vm.set_boot_order']) expect(isWriteMethod(m), m).toBe(false);
	});
});
