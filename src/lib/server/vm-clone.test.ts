import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { parseVmCloneInput, runVmClone, vmCloneBlocked } from './vm-clone.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import type { VmRow } from '../vms.ts';

const vm = (over: Partial<VmRow> = {}): VmRow => ({ id: 3, name: 'test_vm', description: '', state: 'STOPPED', domainState: null, pid: null, vcpus: 1, cores: 1, threads: 1, memory: 512 * 1024 ** 2, minMemory: null, memoryInUse: null, autostart: false, uefi: true, secureBoot: false, tpm: false, cpuMode: 'CUSTOM', cpuModel: null, machineType: null, shutdownTimeout: 90, cpuset: null, pinVcpus: false, time: 'LOCAL', hasDisplay: false, devices: [], ...over });

describe('parseVmCloneInput', () => {
	it('takes an id and a name, nothing else', () => {
		expect(parseVmCloneInput({ id: 3, name: ' copy1 ' })).toEqual({ id: 3, name: 'copy1' });
		expect(() => parseVmCloneInput({ id: 3, name: 'x', force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseVmCloneInput({ id: 3 })).toThrow(/name/);
		expect(() => parseVmCloneInput({ id: '3', name: 'x' })).toThrow(/Pick a virtual machine/);
		expect(() => parseVmCloneInput({ id: 3, name: null })).toThrow(/name/);
	});
});

describe('vmCloneBlocked', () => {
	it('clones a stopped VM to a free, valid name', () => {
		expect(vmCloneBlocked({ id: 3, name: 'copy1' }, [vm()])).toBeNull();
	});
	it('refuses a bad or taken name (any case), a running or other state, a gone VM and an unreadable list', () => {
		expect(vmCloneBlocked({ id: 3, name: '' }, [vm()])).toMatch(/Give the virtual machine a name/);
		expect(vmCloneBlocked({ id: 3, name: 'my-copy' }, [vm()])).toMatch(/letters, digits and _/);
		expect(vmCloneBlocked({ id: 3, name: 'TEST_VM' }, [vm()])).toMatch(/exists already/);
		expect(vmCloneBlocked({ id: 3, name: 'copy1' }, [vm({ state: 'RUNNING' })])).toMatch(/Shut it down first/);
		expect(vmCloneBlocked({ id: 3, name: 'copy1' }, [vm({ state: 'SUSPENDED' })])).toMatch(/suspended, not stopped/);
		expect(vmCloneBlocked({ id: 9, name: 'copy1' }, [vm()])).toMatch(/gone/);
		expect(vmCloneBlocked({ id: 3, name: 'copy1' }, null)).toMatch(/could not be read/);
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
		server.handlers.set('vm.clone', () => true);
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

	it('sends the id and the typed name, and audits both VM names', async () => {
		expect(await runVmClone(writer, actor, { id: 3, name: 'copy1' }, { id: 3, name: 'test_vm' })).toBe(true);
		expect(server.calls.filter((c) => c.method === 'vm.clone').map((c) => c.params)).toEqual([[3, 'copy1']]);
		const targets = audit.map((l) => JSON.parse(l.slice(8)).target);
		expect(targets).toContain('clone virtual machine test_vm to copy1');
	});
	it('reports a false answer', async () => {
		server.handlers.set('vm.clone', () => false);
		expect(await runVmClone(writer, actor, { id: 3, name: 'copy1' }, { id: 3, name: 'test_vm' })).toBe(false);
	});
});

describe('allowlist', () => {
	it('lists clone as a write and never an automatic name or any other VM method', () => {
		expect(isWriteMethod('vm.clone')).toBe(true);
		expect(isReadMethod('vm.clone')).toBe(false);
		for (const m of ['vm.update_clone', 'vm.export', 'vm.migrate']) expect(isWriteMethod(m), m).toBe(false);
	});
});
