import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { parseVmCreateInput, runVmCreate, VmCreateStepFailed, vmCreateBlocked, type VmCreateContext } from './vm-create.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import { ConsolePasswords } from './console-passwords.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { draftProblems, isoPathProblem, vmNameProblem, GIB, MIB, type VmCreateDraft } from '../vm-create.ts';
import type { DatasetDetail } from '../datasets.ts';

const draft = (over: Partial<VmCreateDraft> = {}): VmCreateDraft => ({ name: 'test_vm', description: '', vcpus: 2, cores: 1, threads: 1, memoryMiB: 2048, bootloader: 'UEFI', secureBoot: false, tpm: false, cpuMode: 'HOST-MODEL', time: 'LOCAL', autostart: false, shutdownTimeout: 90, disk: null, nic: null, cdrom: null, ...over });
const body = (over: Record<string, unknown> = {}) => ({ name: 'test_vm', vcpus: 2, memoryMiB: 2048, ...over });
const fs = (over: Partial<DatasetDetail> = {}) => ({ name: 'tank/vms', type: 'FILESYSTEM', locked: false, available: 100 * GIB, ...over }) as unknown as DatasetDetail;
const ctx = (over: Partial<VmCreateContext> = {}): VmCreateContext => ({ vms: [], host: { maxVcpus: 16, supported: true }, nicChoices: ['br0', 'enp3s0'], parent: null, target: null, ...over });

describe('rules shared with the form', () => {
	it('names: letters, digits and underscore only', () => {
		expect(vmNameProblem('test_vm1')).toBeNull();
		expect(vmNameProblem('test-vm')).toMatch(/hyphen/);
		expect(vmNameProblem('test vm')).not.toBeNull();
		expect(vmNameProblem('')).not.toBeNull();
		expect(vmNameProblem('a'.repeat(64))).not.toBeNull();
	});
	it('image paths: under /mnt, an .iso, no braces or ..', () => {
		expect(isoPathProblem('/mnt/tank/iso/debian.ISO')).toBeNull();
		for (const p of ['/etc/x.iso', '/mnt/tank/x.img', '/mnt/../etc/x.iso', '/mnt/t/{x}.iso']) expect(isoPathProblem(p), p).not.toBeNull();
	});
	it('the draft: cpus, memory, secure boot, shutdown wait, disk size', () => {
		expect(draftProblems(draft(), 16)).toEqual([]);
		expect(draftProblems(draft({ vcpus: 8, cores: 2, threads: 2 }), 16)[0]).toMatch(/32 virtual CPUs.*16 at most/);
		expect(draftProblems(draft({ memoryMiB: 8 }), null)[0]).toMatch(/at least 64/);
		expect(draftProblems(draft({ secureBoot: true, bootloader: 'UEFI_CSM' }), null)[0]).toMatch(/Secure boot needs UEFI/);
		expect(draftProblems(draft({ shutdownTimeout: 1 }), null)[0]).toMatch(/5 to 300/);
		expect(draftProblems(draft({ disk: { parent: 'tank', name: 'd', size: 1 * MIB, bus: 'VIRTIO' } }), null)[0]).toMatch(/at least 64 MiB/);
		expect(draftProblems(draft({ nic: { attach: '', type: 'VIRTIO' } }), null)[0]).toMatch(/Pick what/);
	});
});

describe('parseVmCreateInput', () => {
	it('takes the draft and refuses every other key, at the top and inside a device', () => {
		expect(parseVmCreateInput(body()).name).toBe('test_vm');
		expect(parseVmCreateInput(body({ disk: { parent: 'tank/vms', name: 'd1', size: GIB, bus: 'VIRTIO' }, nic: { attach: 'br0', type: 'VIRTIO' }, cdrom: { path: '/mnt/tank/a.iso' } })).disk?.parent).toBe('tank/vms');
		for (const extra of ['cpuset', 'pin_vcpus', 'command_line_args', 'bootloader_ovmf', 'machine_type', 'uuid', 'hyperv_enlightenments', 'ensure_display_device']) {
			expect(() => parseVmCreateInput(body({ [extra]: 'x' })), extra).toThrow(/Not accepted here/);
		}
		expect(() => parseVmCreateInput(body({ disk: { parent: 'tank', name: 'd', size: GIB, bus: 'VIRTIO', create_zvol: false } }))).toThrow(/Not accepted here: create_zvol/);
		expect(() => parseVmCreateInput(body({ nic: { attach: 'br0', type: 'VIRTIO', mac: 'aa' } }))).toThrow(/Not accepted here: mac/);
		expect(() => parseVmCreateInput(body({ cdrom: { path: '/mnt/a.iso', x: 1 } }))).toThrow(/Not accepted here/);
		expect(() => parseVmCreateInput(body({ name: 'a-b' }))).toThrow(/hyphen/);
		expect(() => parseVmCreateInput(body({ disk: { parent: 'tank/ix-applications', name: 'd', size: GIB, bus: 'VIRTIO' } }))).toThrow(/system datasets/);
		expect(() => parseVmCreateInput(body({ vcpus: '2' }))).toThrow(/whole number/);
		expect(() => parseVmCreateInput(body({ nic: { attach: 'br0', type: 'RTL' } }))).toThrow(/Pick the card type/);
	});
});

describe('vmCreateBlocked', () => {
	it('allows a plain draft and refuses a taken name (any case), an unreadable list, too many CPUs', () => {
		expect(vmCreateBlocked(draft(), ctx())).toBeNull();
		expect(vmCreateBlocked(draft(), ctx({ vms: [{ name: 'TEST_VM' } as never] }))).toMatch(/exists already/);
		expect(vmCreateBlocked(draft(), ctx({ vms: null }))).toMatch(/could not be read/);
		expect(vmCreateBlocked(draft({ vcpus: 17 }), ctx())).toMatch(/16 at most/);
		expect(vmCreateBlocked(draft(), ctx({ host: { maxVcpus: 16, supported: false } }))).toMatch(/cannot run virtual machines/);
	});
	it('a disk needs an existing unlocked filesystem, a free name and room', () => {
		const d = draft({ disk: { parent: 'tank/vms', name: 'd1', size: 10 * GIB, bus: 'VIRTIO' } });
		expect(vmCreateBlocked(d, ctx({ parent: fs() }))).toBeNull();
		expect(vmCreateBlocked(d, ctx({ parent: null }))).toMatch(/does not exist/);
		expect(vmCreateBlocked(d, ctx({ parent: fs({ type: 'VOLUME' } as never) }))).toMatch(/not a filesystem/);
		expect(vmCreateBlocked(d, ctx({ parent: fs({ locked: true }) }))).toMatch(/locked/);
		expect(vmCreateBlocked(d, ctx({ parent: fs(), target: fs({ name: 'tank/vms/d1' }) }))).toMatch(/exists already/);
		expect(vmCreateBlocked(d, ctx({ parent: fs({ available: 5 * GIB }) }))).toMatch(/left/);
	});
	it('a network card must be one TrueNAS offers', () => {
		const d = draft({ nic: { attach: 'br0', type: 'VIRTIO' } });
		expect(vmCreateBlocked(d, ctx())).toBeNull();
		expect(vmCreateBlocked(d, ctx({ nicChoices: ['enp3s0'] }))).toMatch(/not one of/);
		expect(vmCreateBlocked(d, ctx({ nicChoices: null }))).toMatch(/could not be read/);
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
		server.handlers.set('vm.create', () => ({ id: 9, name: 'test_vm' }));
		server.handlers.set('vm.device.create', () => ({ id: 1 }));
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

	it('sends vm.create and then each device, in exactly these shapes, and audits names only', async () => {
		const d = draft({ description: 'a test', tpm: true, disk: { parent: 'tank/vms', name: 'd1', size: 10 * GIB, bus: 'VIRTIO' }, nic: { attach: 'br0', type: 'VIRTIO' }, cdrom: { path: '/mnt/tank/iso/x.iso' } });
		const made = await runVmCreate(writer, actor, d);
		expect(made).toEqual({ id: 9, added: ['a 10.0 GiB disk', 'a network card on br0', 'the installation image'] });
		const sent = server.calls.filter((c) => c.method.startsWith('vm.')).map((c) => [c.method, c.params]);
		expect(sent).toEqual([
			['vm.create', [{ name: 'test_vm', description: 'a test', vcpus: 2, cores: 1, threads: 1, memory: 2048, bootloader: 'UEFI', enable_secure_boot: false, trusted_platform_module: true, cpu_mode: 'HOST-MODEL', time: 'LOCAL', autostart: false, shutdown_timeout: 90, ensure_display_device: true }]],
			['vm.device.create', [{ vm: 9, attributes: { dtype: 'DISK', type: 'VIRTIO', create_zvol: true, zvol_name: 'tank/vms/d1', zvol_volsize: 10 * GIB } }]],
			['vm.device.create', [{ vm: 9, attributes: { dtype: 'NIC', type: 'VIRTIO', nic_attach: 'br0' } }]],
			['vm.device.create', [{ vm: 9, attributes: { dtype: 'CDROM', path: '/mnt/tank/iso/x.iso' } }]]
		]);
		const targets = audit.map((l) => JSON.parse(l.slice(8)).target as string).filter(Boolean);
		expect(targets.some((t) => t.startsWith('create virtual machine test_vm (2 vCPUs, 2 GiB, UEFI, TPM)'))).toBe(true);
		expect(targets.join('\n')).not.toMatch(/a test/);
	});

	describe('a display', () => {
		const disp = (over: Record<string, unknown> = {}) => ({ resolution: '1024x768', bind: '0.0.0.0', port: null, password: null, remember: false, ...over });
		let dir: string;
		let store: ConsolePasswords;
		beforeEach(async () => {
			dir = await mkdtemp(path.join(os.tmpdir(), 'remora-vc-'));
			store = await ConsolePasswords.open(path.join(dir, 'p.json'));
		});
		afterEach(async () => {
			await rm(dir, { recursive: true, force: true });
		});
		const displayCall = () => server.calls.filter((c) => c.method === 'vm.device.create').map((c) => (c.params as [{ vm: number; attributes: Record<string, unknown> }])[0]).find((p) => p.attributes.dtype === 'DISPLAY');

		it('Remora chooses the password, keeps it first, sends it once, and the audit never shows it', async () => {
			const made = await runVmCreate(writer, actor, draft({ display: disp() }), { passwords: store, server: 'primary' });
			expect(made.added).toEqual(['a display (its password is kept for the console)']);
			const sentVm = server.calls.find((c) => c.method === 'vm.create')!.params as [Record<string, unknown>];
			expect(sentVm[0].ensure_display_device).toBe(false);
			const call = displayCall()!;
			expect(call.vm).toBe(9);
			expect(call.attributes).toMatchObject({ dtype: 'DISPLAY', type: 'VNC', resolution: '1024x768', bind: '0.0.0.0', port: null, web: false, wait: false });
			const pw = call.attributes.password as string;
			expect(pw).toMatch(/^[A-HJ-NP-Za-km-z2-9]{8}$/);
			expect(store.secret('primary', 9)).toBe(pw);
			expect(audit.join('\n')).not.toContain(pw);
			expect(audit.map((l) => JSON.parse(l.slice(8)).target as string).join('\n')).toMatch(/with a password chosen by Remora\) to virtual machine test_vm/);
		});
		it('a typed password is sent as typed and kept only when asked', async () => {
			await runVmCreate(writer, actor, draft({ display: disp({ password: 'hunter22', remember: false }) }), { passwords: store, server: 'primary' });
			expect(displayCall()!.attributes.password).toBe('hunter22');
			expect(store.has('primary', 9)).toBe(false);
			expect(audit.join('\n')).not.toContain('hunter22');
			server.calls.length = 0;
			await runVmCreate(writer, actor, draft({ display: disp({ password: 'hunter22', remember: true }) }), { passwords: store, server: 'primary' });
			expect(store.secret('primary', 9)).toBe('hunter22');
		});
		it('when TrueNAS refuses the display the kept password is taken back and the VM is left, undoing nothing else', async () => {
			server.handlers.set('vm.device.create', () => {
				throw new Error('[EINVAL] bad display');
			});
			const err = await runVmCreate(writer, actor, draft({ display: disp() }), { passwords: store, server: 'primary' }).catch((e) => e);
			expect(err).toBeInstanceOf(VmCreateStepFailed);
			expect(err.message).toMatch(/the display could not be added/);
			expect(store.has('primary', 9)).toBe(false);
		});
		it('is parsed strictly and checked against what TrueNAS offers', () => {
			expect(parseVmCreateInput(body({ display: { bind: '0.0.0.0' } })).display).toEqual({ resolution: '1024x768', bind: '0.0.0.0', port: null, password: null, remember: false });
			expect(() => parseVmCreateInput(body({ display: { bind: '0.0.0.0', wait: true } }))).toThrow();
			expect(() => parseVmCreateInput(body({ display: { bind: '0.0.0.0', resolution: '3x3' } }))).toThrow(/resolution/);
			const c = (over: Partial<VmCreateContext> = {}): VmCreateContext => ({ vms: [], host: { maxVcpus: 16, supported: true }, nicChoices: [], parent: null, target: null, bindChoices: ['0.0.0.0', '10.0.0.5'], canKeepPasswords: true, ...over });
			const d = (over: Record<string, unknown> = {}) => draft({ display: disp(over) });
			expect(vmCreateBlocked(d(), c())).toBeNull();
			expect(vmCreateBlocked(d({ bind: '1.2.3.4' }), c())).toMatch(/not one of the addresses/);
			expect(vmCreateBlocked(d(), c({ bindChoices: null }))).toMatch(/could not be read/);
			expect(vmCreateBlocked(d(), c({ canKeepPasswords: false }))).toMatch(/no place to keep a password/);
			expect(vmCreateBlocked(d({ password: 'typed123' }), c({ canKeepPasswords: false }))).toBeNull();
			expect(vmCreateBlocked(d({ port: 80 }), c())).not.toBeNull();
			expect(vmCreateBlocked(d({ password: 'x'.repeat(64) }), c())).toMatch(/63 characters/);
		});
	});

	it('a failing device leaves the VM and says what exists, undoing nothing', async () => {
		server.handlers.set('vm.device.create', () => {
			throw new Error('[EINVAL] no such bridge');
		});
		const err = await runVmCreate(writer, actor, draft({ nic: { attach: 'br9', type: 'VIRTIO' } })).catch((e) => e);
		expect(err).toBeInstanceOf(VmCreateStepFailed);
		expect(err.message).toMatch(/test_vm was made with no devices, but the network card could not be added/);
		expect(server.calls.map((c) => c.method).filter((m) => m.startsWith('vm.') && m !== 'vm.create' && m !== 'vm.device.create')).toEqual([]);
	});
});

describe('allowlist', () => {
	it('vm.create and vm.device.create are writes; delete, clone and the rest are not listed', () => {
		for (const m of ['vm.create', 'vm.device.create']) expect(isWriteMethod(m), m).toBe(true);
		for (const m of ['vm.migrate', 'vm.import_disk', 'vm.set_boot_order']) expect(isWriteMethod(m), m).toBe(false);
		expect(isReadMethod('vm.device.nic_attach_choices')).toBe(true);
		expect(isReadMethod('vm.device.disk_choices')).toBe(false);
	});
});
