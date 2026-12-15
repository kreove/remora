/**
 * Volumes (zvols): a block device made from a pool, for an iSCSI extent, an NVMe-oF namespace or a virtual machine disk.
 * Pure rules shared by the server (which checks every request again) and the form.
 *
 * Remora creates a volume, makes one larger and deletes an unused one. It never makes one smaller (that cuts off the end of the disk and
 * whatever is stored there), never sends `force_size`, and never touches a volume's other settings.
 */

const MiB = 1024 ** 2;

/** Block sizes the form offers, in bytes. TrueNAS's own default (16 KiB, 128 KiB on a dRAID pool) is used when none is chosen. */
export const ZVOL_BLOCK_SIZES = [4096, 8192, 16384, 32768, 65536, 131072] as const;
export type ZvolBlockSize = (typeof ZVOL_BLOCK_SIZES)[number];

/** TrueNAS takes the block size as text. */
export const BLOCK_SIZE_TEXT: Record<ZvolBlockSize, '4K' | '8K' | '16K' | '32K' | '64K' | '128K'> = { 4096: '4K', 8192: '8K', 16384: '16K', 32768: '32K', 65536: '64K', 131072: '128K' };

export function isBlockSize(n: unknown): n is ZvolBlockSize {
	return typeof n === 'number' && (ZVOL_BLOCK_SIZES as readonly number[]).includes(n);
}

/** The smallest volume Remora makes. */
export const MIN_ZVOL = 16 * MiB;

/** TrueNAS refuses a volume larger than this share of the space left unless it is forced, and Remora never forces. */
export const MAX_SHARE_OF_FREE = 0.8;

/**
 * Why a new volume of this size does not fit in `available` bytes (null: it does). A full-size volume needs all of it set aside at once; a thin one
 * needs none, but TrueNAS still keeps a volume under 80% of what is left.
 */
export function zvolFitProblem(size: number, available: number | null, sparse: boolean, text: (bytes: number) => string): string | null {
	if (available === null) return null;
	if (!sparse && size > available) return `Only ${text(available)} is left for data there and a full-size volume needs ${text(size)}: make it smaller, or thin.`;
	if (size > available * MAX_SHARE_OF_FREE) return `TrueNAS keeps a volume under 80% of the space left, and ${text(available)} is left there: make it smaller.`;
	return null;
}

/** The block device path TrueNAS gives an iSCSI extent or an NVMe-oF namespace for a volume. */
export function zvolPath(name: string): string {
	return `zvol/${name}`;
}

/**
 * Why a volume can't have this size (null: fine). A size is a whole number of MiB, so it is a multiple of every block size, and
 * at least a GiB. `blockSize` is the block size the volume has (or will have), when it is known.
 */
export function zvolSizeProblem(size: number, blockSize: number | null = null): string | null {
	if (!Number.isSafeInteger(size) || size <= 0) return 'The size must be a number.';
	if (size < MIN_ZVOL) return 'A volume is at least 16 MiB.';
	if (size % MiB !== 0) return 'The size must be a whole number of MiB.';
	if (blockSize !== null && size % blockSize !== 0) return 'The size must be a multiple of the block size.';
	return null;
}

/** What a volume is used by, read fresh before a delete: the extents and namespaces that name it, and the parts that could not be read. */
export interface ZvolUsage {
	usedBy: string[];
	/** What could not be checked ("iSCSI", "NVMe-oF"); a delete waits until it can. */
	unknown: string[];
}

/** The units the volume size fields offer. MiB is there because a volume's size is a whole number of MiB, which GiB with decimals can't always say. */
export const ZVOL_UNITS = ['MiB', 'GiB', 'TiB'] as const;
export type ZvolUnit = (typeof ZVOL_UNITS)[number];
const UNIT_BYTES: Record<ZvolUnit, number> = { MiB, GiB: 1024 ** 3, TiB: 1024 ** 4 };

/** Bytes as an amount and the largest unit that says it exactly (700 MiB, 3 GiB, 2 TiB). */
export function splitVolumeSize(bytes: number | null): { amount: string; unit: ZvolUnit } {
	if (!bytes) return { amount: '', unit: 'GiB' };
	for (const unit of ['TiB', 'GiB', 'MiB'] as const) if (bytes % UNIT_BYTES[unit] === 0) return { amount: String(bytes / UNIT_BYTES[unit]), unit };
	return { amount: String(Number((bytes / UNIT_BYTES.GiB).toFixed(3))), unit: 'GiB' };
}

/** An amount and a unit from the form as bytes. Empty or 0 is null; undefined when it can't be read. */
export function joinVolumeSize(amount: string, unit: ZvolUnit): number | null | undefined {
	const a = amount.trim().replace(',', '.');
	if (a === '' || a === '0') return null;
	if (!/^[0-9]+([.][0-9]+)?$/.test(a)) return undefined;
	const bytes = Math.round(Number(a) * UNIT_BYTES[unit]);
	return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined;
}
