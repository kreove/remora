/**
 * PCI and USB passthrough for a virtual machine (user's OK 2026-12-19: "Do it", after the plan for USB and PCI passthrough). The shapes the dialog and the server share and the pure
 * rules. Remora only **adds and removes** these devices on a stopped VM, and only ones TrueNAS lists and says can be used: it never edits one, never starts the VM for it, never
 * names a device the browser typed (the dialog sends the identifier TrueNAS gave, and the server looks the rest up itself). CPU pinning and NUMA sets are not offered.
 */

/** The USB controller types TrueNAS offers a VM (`vm.device.usb_controller_choices`); the default of its own form is `nec-xhci`. */
export const USB_CONTROLLERS = ['nec-xhci', 'qemu-xhci', 'piix3-uhci', 'piix4-uhci', 'ehci', 'ich9-ehci1'] as const;
export type UsbController = (typeof USB_CONTROLLERS)[number];
export const DEFAULT_USB_CONTROLLER: UsbController = 'nec-xhci';

/** One PCI device of the host as TrueNAS lists it for passthrough. */
export interface PciChoice {
	/** TrueNAS's identifier for it: what `pptdev` is set to. */
	id: string;
	description: string;
	vendor: string | null;
	product: string | null;
	/** PCI class, in TrueNAS's words (for example `VGA_COMPATIBLE_CONTROLLER`). */
	cls: string | null;
	/** The PCI address, `0000:03:00.0`. */
	address: string | null;
	available: boolean;
	/** TrueNAS says the host itself needs this device. */
	critical: boolean;
	error: string | null;
	resetDefined: boolean;
	drivers: string[];
	/** The IOMMU group and the other devices in it (the whole group goes to the VM together). */
	group: number | null;
	groupOthers: string[];
}

/** One USB device of the host as TrueNAS lists it for passthrough. */
export interface UsbChoice {
	id: string;
	description: string;
	vendor: string | null;
	product: string | null;
	vendorId: string | null;
	productId: string | null;
	bus: string | null;
	device: string | null;
	available: boolean;
	error: string | null;
}

/** What the host offers, each part null when TrueNAS could not say. */
export interface Passthrough {
	iommu: boolean | null;
	pci: PciChoice[] | null;
	usb: UsbChoice[] | null;
	controllers: string[] | null;
}

/** Why a PCI device can't be given to a VM (null: it can). The host's own devices and ones TrueNAS reports as unusable are never offered. */
export function pciProblem(c: PciChoice | undefined, iommu: boolean | null, all: readonly PciChoice[]): string | null {
	if (!c) return 'TrueNAS does not list that PCI device (any more). Reload the dialog.';
	if (iommu === false) return 'The host has no IOMMU switched on, so PCI devices can not be passed through.';
	if (iommu === null) return 'Could not read whether the host has an IOMMU, so nothing is added.';
	if (c.critical) return `${c.description} is critical to the host (TrueNAS says so), so it can not be given to a virtual machine.`;
	if (c.error) return `TrueNAS says ${c.description} can not be used for passthrough: ${c.error}`;
	if (!c.available) return `TrueNAS does not offer ${c.description} for passthrough right now (the host is using it).`;
	// A bridge carries other devices: handing one over is never what a person means to do.
	if (c.cls !== null && /^0x06/i.test(c.cls)) return `${c.description} is a bridge, which Remora does not pass through.`;
	// The IOMMU group goes to the virtual machine as a whole: refuse when another device in it is one the host uses.
	for (const a of c.groupOthers) {
		const m = all.find((x) => x.address === a);
		if (m && (!m.available || m.critical)) return `${c.description} shares an IOMMU group with ${m.description}, which the host is using, so the group can not go to a virtual machine.`;
	}
	return null;
}

/** What to be careful about when a PCI device is chosen (shown, not blocking). */
export function pciWarnings(c: PciChoice): string[] {
	const out = ['While the virtual machine runs, the host loses this device: nothing on the host can use it until the machine is stopped.'];
	if (c.groupOthers.length) out.push(`It shares an IOMMU group with ${c.groupOthers.length} other device${c.groupOthers.length === 1 ? '' : 's'} (${c.groupOthers.join(', ')}); the group goes to the virtual machine together.`);
	if (!c.resetDefined) out.push('TrueNAS reports no proper reset for this device: after the virtual machine stops it may stay unusable until the host restarts.');
	return out;
}

/** Why a USB device can't be given to a VM (null: it can). */
export function usbProblem(c: UsbChoice | undefined, controller: string, controllers: readonly string[] | null): string | null {
	if (!c) return 'TrueNAS does not list that USB device (any more). Reload the dialog.';
	if (c.error) return `TrueNAS says ${c.description} can not be used for passthrough: ${c.error}`;
	if (!c.available) return `TrueNAS does not offer ${c.description} for passthrough right now.`;
	if (!c.vendorId || !c.productId) return `TrueNAS gave no vendor and product identifiers for ${c.description}, so it can not be told apart from other devices.`;
	if (!(USB_CONTROLLERS as readonly string[]).includes(controller)) return 'Pick a USB controller type from the list.';
	if (controllers !== null && !controllers.includes(controller)) return `${controller} is not a controller type TrueNAS offers.`;
	return null;
}

/** A PCI or USB device of a VM as the dialog shows it (names TrueNAS gave; never anything secret). */
export interface PassthroughDevice {
	pptdev?: string | null;
	usbVendorId?: string | null;
	usbProductId?: string | null;
	usbController?: string | null;
	/** The host USB device path when the device is given as a path. */
	usbDevice?: string | null;
}
