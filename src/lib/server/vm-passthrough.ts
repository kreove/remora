/**
 * Shaping what TrueNAS lists for PCI and USB passthrough (`vm.device.passthrough_device_choices`, `usb_passthrough_choices`, `usb_controller_choices`, `iommu_enabled`) into the dialog's
 * choices. Reads only. Nothing in these answers is secret (device names, vendor and product identifiers, kernel driver names); serial numbers are not part of them and are not picked up.
 */
import type { PciChoice, Passthrough, UsbChoice } from '../vm-passthrough.ts';

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

const hex = (v: unknown, width: number): string | null => {
	const t = text(v);
	if (t === null) return null;
	const n = /^0x[0-9a-f]+$/i.test(t) ? parseInt(t.slice(2), 16) : /^\d+$/.test(t) ? Number(t) : NaN;
	return Number.isFinite(n) ? n.toString(16).padStart(width, '0') : null;
};

/** A PCI address as `0000:00:16.0`. A device's own fields are decimal (`slot: "22"`) while its IOMMU group lists hex (`"0x16"`): both come out the same here. */
const addr = (a: Record<string, unknown>): string | null => {
	const d = hex(a.domain, 4);
	const b = hex(a.bus, 2);
	const s = hex(a.slot, 2);
	const f = hex(a.function, 1);
	return d !== null && b !== null && s !== null && f !== null ? `${d}:${b}:${s}.${f}` : null;
};

export function toPciChoices(raw: unknown): PciChoice[] {
	const out: PciChoice[] = [];
	for (const [id, v] of Object.entries(rec(raw))) {
		const o = rec(v);
		const cap = rec(o.capability);
		// The device's path ends in its address (`/sys/bus/pci/devices/0000:00:16.0`); the capability fields are the fallback.
		const fromPath = /([0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7])$/i.exec(text(o.device_path) ?? '')?.[1]?.toLowerCase() ?? null;
		const own = fromPath ?? addr(cap);
		const group = rec(o.iommu_group);
		const members = Array.isArray(group.addresses) ? group.addresses.map((a) => addr(rec(a))).filter((a): a is string => a !== null) : [];
		out.push({
			id,
			description: text(o.description) ?? id,
			vendor: text(cap.vendor),
			product: text(cap.product),
			cls: text(cap.class),
			address: own,
			available: o.available === true,
			critical: o.critical === true,
			error: text(o.error),
			resetDefined: o.reset_mechanism_defined === true,
			drivers: Array.isArray(o.drivers) ? o.drivers.filter((d): d is string => typeof d === 'string') : [],
			group: typeof group.number === 'number' ? group.number : null,
			groupOthers: members.filter((m) => m !== own)
		});
	}
	return out.sort((a, b) => a.description.localeCompare(b.description));
}

export function toUsbChoices(raw: unknown): UsbChoice[] {
	const out: UsbChoice[] = [];
	for (const [id, v] of Object.entries(rec(raw))) {
		const o = rec(v);
		const cap = rec(o.capability);
		out.push({
			id,
			description: text(o.description) ?? id,
			vendor: text(cap.vendor),
			product: text(cap.product),
			vendorId: text(cap.vendor_id),
			productId: text(cap.product_id),
			bus: text(cap.bus),
			device: text(cap.device),
			available: o.available === true,
			error: text(o.error)
		});
	}
	return out.sort((a, b) => a.description.localeCompare(b.description));
}

/** Each part is null when TrueNAS could not say, so a part that failed is never taken for "nothing offered". */
export function toPassthrough(parts: { iommu: unknown; pci: unknown; usb: unknown; controllers: unknown } | { iommu: null; pci: null; usb: null; controllers: null }): Passthrough {
	return {
		iommu: typeof parts.iommu === 'boolean' ? parts.iommu : null,
		pci: parts.pci === null || parts.pci === undefined ? null : toPciChoices(parts.pci),
		usb: parts.usb === null || parts.usb === undefined ? null : toUsbChoices(parts.usb),
		controllers: parts.controllers === null || parts.controllers === undefined ? null : Object.keys(rec(parts.controllers))
	};
}
