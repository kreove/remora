import { describe, expect, it } from 'vitest';
import { cpuLabel, vmNotes, vmState, type VmHost, type VmRow } from './vms.ts';

const host: VmHost = { supported: true, unsupportedReason: null, availableMemory: 8 * 1024 ** 3, maxVcpus: 16, cores: 8 };
const vm = (o: Partial<VmRow> = {}): VmRow => ({ id: 1, name: 'web', description: '', state: 'RUNNING', domainState: 'RUNNING', pid: 10, vcpus: 2, cores: 2, threads: 1, memory: 2 * 1024 ** 3, minMemory: null, memoryInUse: null, autostart: false, uefi: true, secureBoot: false, tpm: false, cpuMode: 'CUSTOM', cpuModel: null, machineType: null, shutdownTimeout: 90, cpuset: null, pinVcpus: false, time: 'LOCAL', hasDisplay: true, devices: [], ...o });

describe('state', () => {
	it('reads the states TrueNAS uses and calls the rest unknown', () => {
		expect(vmState('RUNNING')).toBe('RUNNING');
		expect(vmState('stopped')).toBe('STOPPED');
		expect(vmState('SUSPENDED')).toBe('SUSPENDED');
		expect(vmState('PAUSED')).toBe('UNKNOWN');
		expect(vmState(null)).toBe('UNKNOWN');
	});
});

describe('cpuLabel', () => {
	it('shows the topology only when it says more than the count', () => {
		expect(cpuLabel({ vcpus: 1, cores: 1, threads: 1 })).toBe('1 vCPU');
		expect(cpuLabel({ vcpus: 2, cores: 2, threads: 1 })).toBe('2 vCPUs');
		expect(cpuLabel({ vcpus: 4, cores: 2, threads: 2 })).toBe('4 vCPUs (2 cores × 2 threads)');
	});
});

describe('notes', () => {
	it('is quiet for a healthy host', () => {
		expect(vmNotes([vm()], host)).toEqual([]);
		expect(vmNotes([], host)).toEqual([]);
	});
	it('says when virtualisation is off, red if VMs exist', () => {
		expect(vmNotes([], { ...host, supported: false, unsupportedReason: 'disabled in the BIOS' })[0]).toMatchObject({ tone: 'info', text: expect.stringContaining('disabled in the BIOS') });
		expect(vmNotes([vm()], { ...host, supported: false })[0]!.tone).toBe('bad');
	});
	it('flags errors, a stopped autostart VM, no display and too many vCPUs', () => {
		const texts = vmNotes([vm({ name: 'a', state: 'ERROR' }), vm({ name: 'b', state: 'STOPPED', autostart: true }), vm({ name: 'c', hasDisplay: false }), vm({ name: 'd', vcpus: 64 })], host).map((n) => n.text);
		expect(texts).toEqual(['a is in an error state.', 'b starts at boot but is stopped now.', 'c has no display, so there is no console to look at.', 'd has 64 vCPUs, more than the 16 this host supports.']);
	});
	it('warns when the autostart VMs ask for more memory than is free', () => {
		const big = vm({ state: 'STOPPED', autostart: true, memory: 16 * 1024 ** 3 });
		expect(vmNotes([big], host).some((n) => /more memory than is free/.test(n.text))).toBe(true);
		expect(vmNotes([big], { ...host, availableMemory: null }).some((n) => /more memory/.test(n.text))).toBe(false);
	});
});
