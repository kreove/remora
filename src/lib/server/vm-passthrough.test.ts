import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { parseVmEditInput, runVmEdit, vmEditBlocked, type RawDevice, type VmEditContext, type VmEditInput } from './vm-edit.ts';
import { toPassthrough, toPciChoices, toUsbChoices } from './vm-passthrough.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import { pciProblem, pciWarnings, usbProblem, type PciChoice, type UsbChoice } from '../vm-passthrough.ts';
import { GIB } from '../vm-create.ts';
import type { VmRow } from '../vms.ts';

// What file03 (TrueNAS 27.0.0) answers: a device's own address fields are decimal ("22"), its IOMMU group lists hex ("0x16").
const REAL_PCI = {
	pci_0000_00_16_0: {
		capability: { class: '0x078000', domain: '0', bus: '0', slot: '22', function: '0', product: 'C600/X79 series chipset MEI Controller', vendor: 'Intel Corporation' },
		controller_type: 'Communication controller',
		iommu_group: { number: 26, addresses: [{ domain: '0x0000', bus: '0x00', slot: '0x16', function: '0x0' }, { domain: '0x0000', bus: '0x00', slot: '0x16', function: '0x1' }] },
		available: true,
		drivers: [],
		error: null,
		reset_mechanism_defined: false,
		description: "0000:00:16.0 'Communication controller': C600/X79 series chipset MEI Controller by 'Intel Corporation'",
		critical: false,
		device_path: '/sys/bus/pci/devices/0000:00:16.0'
	},
	pci_0000_00_16_1: {
		capability: { class: '0x078000', domain: '0', bus: '0', slot: '22', function: '1', product: 'MEI Controller 2', vendor: 'Intel Corporation' },
		iommu_group: { number: 26, addresses: [{ domain: '0x0000', bus: '0x00', slot: '0x16', function: '0x0' }, { domain: '0x0000', bus: '0x00', slot: '0x16', function: '0x1' }] },
		available: true,
		drivers: [],
		error: null,
		reset_mechanism_defined: false,
		description: "0000:00:16.1 'Communication controller': MEI Controller 2",
		critical: false,
		device_path: '/sys/bus/pci/devices/0000:00:16.1'
	},
	pci_0000_08_00_0: {
		capability: { class: '0x010700', domain: '0', bus: '8', slot: '0', function: '0', product: 'SAS2308', vendor: 'LSI' },
		iommu_group: { number: 39, addresses: [{ domain: '0x0000', bus: '0x08', slot: '0x00', function: '0x0' }] },
		available: false,
		drivers: ['mpt3sas'],
		error: null,
		reset_mechanism_defined: true,
		description: "0000:08:00.0 'Serial Attached SCSI controller': SAS2308",
		critical: false,
		device_path: '/sys/bus/pci/devices/0000:08:00.0'
	},
	pci_0000_00_00_0: {
		capability: { class: '0x060000', domain: '0', bus: '0', slot: '0', function: '0', product: 'DMI2', vendor: 'Intel Corporation' },
		iommu_group: { number: 11, addresses: [{ domain: '0x0000', bus: '0x00', slot: '0x00', function: '0x0' }] },
		available: false,
		drivers: [],
		error: null,
		reset_mechanism_defined: false,
		description: "0000:00:00.0 'Host bridge': DMI2",
		critical: true,
		device_path: '/sys/bus/pci/devices/0000:00:00.0'
	},
	pci_0000_00_1e_0: {
		capability: { class: '0x060401', domain: '0', bus: '0', slot: '30', function: '0', product: '82801 PCI Bridge', vendor: 'Intel' },
		iommu_group: { number: 33, addresses: [{ domain: '0x0000', bus: '0x00', slot: '0x1e', function: '0x0' }] },
		available: true,
		drivers: [],
		error: null,
		reset_mechanism_defined: false,
		description: "0000:00:1e.0 'PCI bridge': 82801 PCI Bridge",
		critical: false,
		device_path: '/sys/bus/pci/devices/0000:00:1e.0'
	},
	pci_0000_06_00_0: {
		capability: { class: '0x030000', domain: '0', bus: '6', slot: '0', function: '0', product: 'G200eR2', vendor: 'Matrox' },
		iommu_group: { number: 37, addresses: [{ domain: '0x0000', bus: '0x05', slot: '0x00', function: '0x0' }, { domain: '0x0000', bus: '0x06', slot: '0x00', function: '0x0' }] },
		available: false,
		drivers: ['mgag200'],
		error: null,
		reset_mechanism_defined: true,
		description: "0000:06:00.0 'VGA compatible controller': G200eR2",
		critical: false,
		device_path: '/sys/bus/pci/devices/0000:06:00.0'
	},
	pci_0000_05_00_0: {
		capability: { class: '0x030200', domain: '0', bus: '5', slot: '0', function: '0', product: 'A card', vendor: 'Someone' },
		iommu_group: { number: 37, addresses: [{ domain: '0x0000', bus: '0x05', slot: '0x00', function: '0x0' }, { domain: '0x0000', bus: '0x06', slot: '0x00', function: '0x0' }] },
		available: true,
		drivers: [],
		error: null,
		reset_mechanism_defined: true,
		description: "0000:05:00.0 'Display controller': A card",
		critical: false,
		device_path: '/sys/bus/pci/devices/0000:05:00.0'
	}
};
const REAL_USB = {
	usb_1_1_6_1: { capability: { product: 'Virtual Keyboard/Mouse', product_id: '0x0249', vendor: 'Avocent Corp.', vendor_id: '0x0624', bus: '1', device: '6' }, available: true, error: null, description: 'Virtual Keyboard/Mouse by Avocent Corp.' },
	usb_1_2: { capability: { product: 'Broken', product_id: null, vendor: 'X', vendor_id: null, bus: '1', device: '2' }, available: true, error: null, description: 'No ids' },
	usb_1_3: { capability: { product: 'Busy', product_id: '0x0001', vendor: 'Y', vendor_id: '0x0002', bus: '1', device: '3' }, available: false, error: 'in use', description: 'Busy thing' }
};
const CONTROLLERS = { 'nec-xhci': 'nec-xhci', 'qemu-xhci': 'qemu-xhci', 'piix3-uhci': 'piix3-uhci', ehci: 'ehci' };

const pt = () => toPassthrough({ iommu: true, pci: REAL_PCI, usb: REAL_USB, controllers: CONTROLLERS });
const pci = (id: string): PciChoice => pt().pci!.find((c) => c.id === id)!;
const usb = (id: string): UsbChoice => pt().usb!.find((c) => c.id === id)!;

describe('shaping what TrueNAS lists', () => {
	it('gives a device and its IOMMU group the same address form, so "the others" are really the others', () => {
		expect(pci('pci_0000_00_16_0')).toMatchObject({ address: '0000:00:16.0', group: 26, groupOthers: ['0000:00:16.1'], cls: '0x078000', available: true, critical: false });
		expect(pci('pci_0000_08_00_0')).toMatchObject({ address: '0000:08:00.0', groupOthers: [], drivers: ['mpt3sas'], available: false });
	});
	it('falls back to the capability fields when there is no device path', () => {
		const c = toPciChoices({ x: { ...REAL_PCI.pci_0000_00_16_0, device_path: null } })[0]!;
		expect(c.address).toBe('0000:00:16.0');
		expect(c.groupOthers).toEqual(['0000:00:16.1']);
	});
	it('USB devices keep their vendor and product identifiers and nothing like a serial number', () => {
		expect(usb('usb_1_1_6_1')).toMatchObject({ vendorId: '0x0624', productId: '0x0249', available: true });
		expect(JSON.stringify(toUsbChoices({ a: { ...REAL_USB.usb_1_1_6_1, serial: 'SN123', capability: { ...REAL_USB.usb_1_1_6_1.capability, serial: 'SN999' } } }))).not.toMatch(/SN\d/);
	});
	it('a part TrueNAS could not answer stays null, never an empty list', () => {
		expect(toPassthrough({ iommu: null, pci: null, usb: null, controllers: null })).toEqual({ iommu: null, pci: null, usb: null, controllers: null });
		expect(toPassthrough({ iommu: true, pci: {}, usb: {}, controllers: {} })).toEqual({ iommu: true, pci: [], usb: [], controllers: [] });
	});
});

describe('the PCI rules', () => {
	const all = () => pt().pci!;
	it('offers a free device that is not a bridge and whose group the host does not use', () => {
		expect(pciProblem(pci('pci_0000_00_16_0'), true, all())).toBeNull();
		expect(pciProblem(pci('pci_0000_05_00_0'), true, all())).toMatch(/shares an IOMMU group with .*G200eR2.*host is using/);
	});
	it('refuses what the host uses, what is critical, bridges, unknown devices and a host without an IOMMU', () => {
		expect(pciProblem(pci('pci_0000_08_00_0'), true, all())).toMatch(/host is using it/);
		expect(pciProblem(pci('pci_0000_00_00_0'), true, all())).toMatch(/critical to the host/);
		expect(pciProblem(pci('pci_0000_00_1e_0'), true, all())).toMatch(/is a bridge/);
		expect(pciProblem(undefined, true, all())).toMatch(/does not list/);
		expect(pciProblem(pci('pci_0000_00_16_0'), false, all())).toMatch(/no IOMMU/);
		expect(pciProblem(pci('pci_0000_00_16_0'), null, all())).toMatch(/Could not read whether/);
		expect(pciProblem({ ...pci('pci_0000_00_16_0'), error: 'broken' }, true, all())).toMatch(/can not be used.*broken/);
	});
	it('warns that the host loses the device, about the group and about a missing reset', () => {
		const w = pciWarnings(pci('pci_0000_00_16_0')).join('\n');
		expect(w).toMatch(/host loses this device/);
		expect(w).toMatch(/1 other device .*0000:00:16\.1/);
		expect(w).toMatch(/no proper reset/);
	});
});

describe('the USB rules', () => {
	const controllers = ['nec-xhci', 'qemu-xhci'];
	it('offers a usable device with identifiers on a controller TrueNAS offers', () => {
		expect(usbProblem(usb('usb_1_1_6_1'), 'nec-xhci', controllers)).toBeNull();
		expect(usbProblem(usb('usb_1_1_6_1'), 'piix3-uhci', controllers)).toMatch(/not a controller type TrueNAS offers/);
		expect(usbProblem(usb('usb_1_1_6_1'), 'made-up', controllers)).toMatch(/Pick a USB controller/);
		expect(usbProblem(usb('usb_1_2'), 'nec-xhci', controllers)).toMatch(/no vendor and product/);
		expect(usbProblem(usb('usb_1_3'), 'nec-xhci', controllers)).toMatch(/can not be used.*in use/);
		expect(usbProblem(undefined, 'nec-xhci', controllers)).toMatch(/does not list/);
	});
});

// --- the VM edit flow ---

const vm = (over: Partial<VmRow> = {}): VmRow => ({ id: 3, name: 'web', description: '', state: 'STOPPED', domainState: null, pid: null, vcpus: 2, cores: 1, threads: 1, memory: 2 * GIB, minMemory: null, memoryInUse: null, autostart: false, uefi: true, secureBoot: false, tpm: false, cpuMode: 'HOST-MODEL', cpuModel: null, machineType: null, shutdownTimeout: 90, cpuset: null, pinVcpus: false, time: 'LOCAL', hasDisplay: false, devices: [], ...over });
const dev = (id: number, attributes: Record<string, unknown>): RawDevice => ({ id, vm: 3, order: 1000 + id, attributes });
const ctx = (over: Partial<VmEditContext> = {}): VmEditContext => ({
	vms: [vm()],
	host: { maxVcpus: 16, supported: true, cores: 8 },
	devices: [],
	nicChoices: [],
	bindChoices: [],
	passthrough: pt(),
	parent: null,
	target: null,
	volume: null,
	volumeUsedBy: [],
	volumeUnknown: [],
	...over
});
const parse = (o: Record<string, unknown>) => parseVmEditInput({ id: 3, ...o });
const addPci = (over: Record<string, unknown> = {}) => ({ action: 'device-add', device: { kind: 'PCI', device: 'pci_0000_00_16_0', confirm: 'web', accept: true, ...over } });
const addUsb = (over: Record<string, unknown> = {}) => ({ action: 'device-add', device: { kind: 'USB', device: 'usb_1_1_6_1', controller: 'nec-xhci', ...over } });

describe('parsing', () => {
	it('takes only the identifier TrueNAS gave: the browser can not name a PCI address, a vendor or a product', () => {
		expect(parse(addPci())).toEqual({ action: 'device-add', id: 3, device: { kind: 'PCI', device: 'pci_0000_00_16_0', confirm: 'web', accept: true } });
		expect(parse(addUsb())).toEqual({ action: 'device-add', id: 3, device: { kind: 'USB', device: 'usb_1_1_6_1', controller: 'nec-xhci' } });
		expect(() => parse(addPci({ pptdev: '0000:00:16.0' }))).toThrow(/Not accepted here: pptdev/);
		expect(() => parse(addUsb({ vendorId: '0x1234' }))).toThrow(/Not accepted here: vendorId/);
		expect(() => parse(addUsb({ productId: '0x1234' }))).toThrow(/Not accepted/);
		expect(() => parse(addUsb({ devicePath: 'usb_1_2' }))).toThrow(/Not accepted/);
		expect(() => parse(addUsb({ confirm: 'web' }))).toThrow(/Not accepted/);
		expect(() => parse(addUsb({ controller: 'made-up' }))).toThrow(/Pick the USB controller type/);
		expect(() => parse(addPci({ device: 5 }))).toThrow(/must be text/);
	});
	it('a PCI add without the confirmation or the tick parses (the rules refuse it), never as accepted by default', () => {
		const p = parse({ action: 'device-add', device: { kind: 'PCI', device: 'pci_0000_00_16_0' } });
		expect(p).toMatchObject({ device: { confirm: '', accept: false } });
	});
	it('a device update never names a PCI or USB device', () => {
		expect(() => parse({ action: 'device-update', deviceId: 5, change: { kind: 'PCI', pptdev: 'x' } })).toThrow();
		expect(() => parse({ action: 'device-update', deviceId: 5, change: { kind: 'USB', controller: 'nec-xhci' } })).toThrow();
	});
});

describe('the checks before a PCI or USB device is added', () => {
	const blocked = (raw: Record<string, unknown>, c = ctx()) => vmEditBlocked(parse(raw), c);
	it('adds a free PCI device to a stopped machine with the name typed and the tick', () => {
		expect(blocked(addPci())).toBeNull();
		expect(blocked(addUsb())).toBeNull();
	});
	it('only on a stopped machine', () => {
		const running = ctx({ vms: [vm({ state: 'RUNNING' })] });
		expect(blocked(addPci(), running)).toMatch(/Shut the virtual machine down first/);
		expect(blocked(addUsb(), running)).toMatch(/Shut the virtual machine down first/);
	});
	it('a PCI device needs the machine\'s name typed and the tick', () => {
		expect(blocked(addPci({ confirm: '' }))).toMatch(/Type the virtual machine's name \(web\)/);
		expect(blocked(addPci({ confirm: 'WEB' }))).toMatch(/Type the virtual machine's name/);
		expect(blocked(addPci({ accept: false }))).toMatch(/Tick the box/);
	});
	it('refuses a device TrueNAS does not list, or says it can not be used', () => {
		expect(blocked(addPci({ device: 'pci_0000_ff_00_0' }))).toMatch(/does not list/);
		expect(blocked(addPci({ device: 'pci_0000_08_00_0' }))).toMatch(/host is using it/);
		expect(blocked(addPci({ device: 'pci_0000_00_00_0' }))).toMatch(/critical/);
		expect(blocked(addPci({ device: 'pci_0000_00_1e_0' }))).toMatch(/bridge/);
		expect(blocked(addUsb({ device: 'usb_1_3' }))).toMatch(/can not be used/);
		expect(blocked(addUsb({ device: 'usb_1_2' }))).toMatch(/no vendor and product/);
		expect(blocked(addUsb({ device: 'usb_9_9' }))).toMatch(/does not list/);
	});
	it('stops when TrueNAS could not say what it offers, rather than guessing', () => {
		const none = { iommu: true, pci: null, usb: null, controllers: null };
		expect(blocked(addPci(), ctx({ passthrough: none }))).toMatch(/could not be read/);
		expect(blocked(addUsb(), ctx({ passthrough: none }))).toMatch(/could not be read/);
		expect(blocked(addPci(), ctx({ passthrough: null }))).toMatch(/could not be read/);
		expect(blocked(addPci(), ctx({ passthrough: { ...pt(), iommu: false } }))).toMatch(/no IOMMU/);
		expect(blocked(addPci(), ctx({ passthrough: { ...pt(), iommu: null } }))).toMatch(/Could not read whether/);
		expect(blocked(addPci(), ctx({ devices: null }))).toMatch(/could not be read/);
	});
	it('the same device twice on one machine is refused', () => {
		expect(blocked(addPci(), ctx({ devices: [dev(7, { dtype: 'PCI', pptdev: 'pci_0000_00_16_0' })] }))).toMatch(/already one of this virtual machine/);
		expect(blocked(addUsb(), ctx({ devices: [dev(8, { dtype: 'USB', usb: { vendor_id: '0x0624', product_id: '0x0249' }, controller_type: 'nec-xhci', device: null })] }))).toMatch(/already one of this virtual machine/);
	});
	it('removing one needs a stopped machine and nothing typed', () => {
		const rm = (deviceId: number, c: VmEditContext) => vmEditBlocked({ action: 'device-remove', id: 3, deviceId, confirm: '', deleteVolume: null }, c);
		const c = ctx({ devices: [dev(7, { dtype: 'PCI', pptdev: 'pci_0000_00_16_0' }), dev(8, { dtype: 'USB', usb: { vendor_id: '0x0624', product_id: '0x0249' } })] });
		expect(rm(7, c)).toBeNull();
		expect(rm(8, c)).toBeNull();
		expect(rm(7, { ...c, vms: [vm({ state: 'RUNNING' })] })).toMatch(/Shut the virtual machine down first/);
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
		server.handlers.set('vm.device.create', () => ({ id: 30 }));
		server.handlers.set('vm.device.delete', () => true);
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
	const run = (input: VmEditInput, c = ctx()) => runVmEdit(writer, actor, input, c);

	it('a PCI device is sent as the identifier TrueNAS gave and nothing else', async () => {
		const r = await run(parse(addPci()) as VmEditInput);
		expect(r).toEqual({ done: 'device-add', appliesAtNextStart: false });
		expect(sent()).toEqual([['vm.device.create', [{ vm: 3, attributes: { dtype: 'PCI', pptdev: 'pci_0000_00_16_0' } }]]]);
		expect(targets().join('\n')).toMatch(/add the PCI device 0000:00:16\.0 'Communication controller'.* \(0000:00:16\.0\) to virtual machine web/);
	});
	it('a USB device is sent by the vendor and product identifiers TrueNAS listed, on the chosen controller, with no host path', async () => {
		await run(parse(addUsb({ controller: 'qemu-xhci' })) as VmEditInput);
		expect(sent()).toEqual([['vm.device.create', [{ vm: 3, attributes: { dtype: 'USB', usb: { vendor_id: '0x0624', product_id: '0x0249' }, controller_type: 'qemu-xhci', device: null } }]]]);
		expect(targets().join('\n')).toMatch(/add the USB device Virtual Keyboard\/Mouse by Avocent Corp\. \(0x0624:0x0249, on a qemu-xhci controller\) to virtual machine web/);
	});
	it('removing one is the same checked delete as for any device: nothing forced, no file, no volume', async () => {
		const c = ctx({ devices: [dev(7, { dtype: 'PCI', pptdev: 'pci_0000_00_16_0' }), dev(8, { dtype: 'USB', usb: { vendor_id: '0x0624', product_id: '0x0249' } })] });
		await run({ action: 'device-remove', id: 3, deviceId: 7, confirm: '', deleteVolume: null }, c);
		await run({ action: 'device-remove', id: 3, deviceId: 8, confirm: '', deleteVolume: null }, c);
		expect(sent()).toEqual([
			['vm.device.delete', [7, { force: false, raw_file: false, zvol: false }]],
			['vm.device.delete', [8, { force: false, raw_file: false, zvol: false }]]
		]);
		expect(targets().join('\n')).toMatch(/remove the PCI device pci_0000_00_16_0 from virtual machine web/);
		expect(targets().join('\n')).toMatch(/remove the USB device 0x0624:0x0249 from virtual machine web/);
	});
	it('no password or key can be in the audit trail of these calls', async () => {
		await run(parse(addPci()) as VmEditInput);
		await run(parse(addUsb()) as VmEditInput);
		expect(audit.join('\n')).not.toMatch(/password|secret|serial/i);
	});
});

describe('allowlist', () => {
	it('the four choice lists are reads; nothing else about passthrough is on any list', () => {
		for (const m of ['vm.device.passthrough_device_choices', 'vm.device.usb_passthrough_choices', 'vm.device.usb_controller_choices', 'vm.device.iommu_enabled']) {
			expect(isReadMethod(m), m).toBe(true);
			expect(isWriteMethod(m), m).toBe(false);
		}
		for (const m of ['vm.device.passthrough_device', 'vm.device.usb_passthrough_device', 'vm.device.convert']) {
			expect(isReadMethod(m), m).toBe(false);
			expect(isWriteMethod(m), m).toBe(false);
		}
		expect(isWriteMethod('vm.device.create')).toBe(true);
	});
});
