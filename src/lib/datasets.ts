/**
 * What the dataset editor shows and may change. Pure and shared by the server (which checks
 * every request again) and the browser form.
 */
import type { AppHold } from './app-mounts.ts';
import type { EncryptionInfo } from './encryption.ts';

/** Settings of one dataset as the editor sees them. `INHERIT` means "use the parent's". */
export interface DatasetSettings {
	comments: string;
	/** Bytes, or null for none. */
	quota: number | null;
	refquota: number | null;
	reservation: number | null;
	refreservation: number | null;
	compression: string;
	atime: string;
	readonly: string;
	snapdir: string;
	/** Largest block ZFS writes in a file (a size such as 128K), how writes are made safe, extra copies of each block (1-3), and whether programs may run from it. */
	recordsize: string;
	sync: string;
	copies: string;
	exec: string;
	/** Percent of a quota at which TrueNAS raises an alert, or INHERIT (use the parent's, or TrueNAS's own default). */
	quota_warning: AlertPercent;
	quota_critical: AlertPercent;
	refquota_warning: AlertPercent;
	refquota_critical: AlertPercent;
}

export type AlertPercent = number | 'INHERIT';

/** The quota alert levels, in the order shown. TrueNAS stores them as user properties of the dataset. */
export const ALERT_KEYS = ['quota_warning', 'quota_critical', 'refquota_warning', 'refquota_critical'] as const;
export type AlertKey = (typeof ALERT_KEYS)[number];

/** A percentage 0-100 as a whole number, or INHERIT. Returns undefined for anything else. */
export function parseAlertPercent(value: unknown): AlertPercent | undefined {
	if (value === 'INHERIT') return 'INHERIT';
	return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100 ? value : undefined;
}

/** Why a warning/critical pair makes no sense (null: fine). Either may be unknown, e.g. inherited. */
export function alertPairProblem(warning: number | null, critical: number | null): string | null {
	if (warning !== null && critical !== null && warning >= critical) return 'the warning level must be lower than the critical level.';
	return null;
}

export type ChoiceKey = 'compression' | 'atime' | 'readonly' | 'snapdir' | 'recordsize' | 'sync' | 'copies' | 'exec';

export const CHOICES: Record<ChoiceKey, readonly string[]> = {
	compression: ['INHERIT', 'OFF', 'LZ4', 'ZSTD', 'GZIP', 'ZLE'],
	atime: ['INHERIT', 'ON', 'OFF'],
	readonly: ['INHERIT', 'ON', 'OFF'],
	snapdir: ['INHERIT', 'HIDDEN', 'VISIBLE', 'DISABLED'],
	recordsize: ['INHERIT', '512', '1K', '2K', '4K', '8K', '16K', '32K', '64K', '128K', '256K', '512K', '1M'],
	sync: ['INHERIT', 'STANDARD', 'ALWAYS', 'DISABLED'],
	copies: ['INHERIT', '1', '2', '3'],
	exec: ['INHERIT', 'ON', 'OFF']
};

/** The settings the create form offers: a new dataset is never read-only and has no use for a snapshot-folder choice. */
export const CREATE_CHOICE_KEYS: readonly ChoiceKey[] = ['compression', 'atime', 'recordsize', 'sync', 'copies', 'exec'];

/** Turning sync off makes ZFS tell a client a write is safe before it is on disk: the last few seconds are lost in a power cut or crash. */
export const SYNC_OFF_WARNING =
	'With sync off, a power cut or crash loses the last few seconds of writes, even ones a client was told were saved. Virtual machine disks, databases and NFS datastores can be left corrupt.';

/** Sizes the editor sends, in the order shown. */
export const SIZE_KEYS = ['quota', 'refquota', 'reservation', 'refreservation'] as const;
export type SizeKey = (typeof SIZE_KEYS)[number];

export interface DatasetDetail {
	name: string;
	type: string;
	mountpoint: string | null;
	used: number | null;
	available: number | null;
	encrypted: boolean;
	locked: boolean;
	/** Where the key is and how it is kept; null for a dataset that is not encrypted. */
	encryption: EncryptionInfo | null;
	/** The snapshot this dataset was cloned from (dataset@snap); null when it is not a clone. */
	origin: string | null;
	/** A volume (zvol)'s size, block size and whether it is thin (sparse); null for a filesystem. */
	volume: { size: number | null; blockSize: number | null; sparse: boolean } | null;
	settings: DatasetSettings;
	/** For settings that are inherited: what is in effect now, and where it comes from. */
	effective: Partial<Record<ChoiceKey, { value: string; from: string | null }>>;
	/** The alert levels in effect where the dataset inherits them (percent, and the dataset that sets it). */
	effective_alerts: Partial<Record<AlertKey, { value: number; from: string | null }>>;
	/** Datasets below this one. */
	children: number;
	snapshots: number;
	/** What uses this dataset: shares, apps and so on, as TrueNAS reports it. */
	attachments: Array<{ type: string; names: string[] }>;
	/** Apps whose mounts include this dataset's folder (see lib/app-mounts.ts); filled in by the hub. */
	app_holds: AppHold[];
	/** Why this dataset can't be edited here (null: it can). */
	edit_blocked: string | null;
	/** Why it can't be deleted from here (null: it can). */
	delete_blocked: string | null;
}

/** A dataset Remora must leave alone: the system dataset and the apps pool's internals. */
export function isProtectedDataset(name: string): boolean {
	return name.split('/').some((part) => part.startsWith('.') || part === 'ix-applications' || part === 'ix-apps');
}

/** TrueNAS refuses a quota or refquota below this (but accepts none). */
export const MIN_QUOTA = 1024 ** 3;

/** One name component of a new dataset. */
const COMPONENT = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
export function isDatasetComponent(s: string): boolean {
	return COMPONENT.test(s);
}

const UNITS: Record<string, number> = { b: 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4, p: 1024 ** 5 };

/**
 * "750 GiB", "1.5T", "500m", "1073741824" → bytes. Empty means none (null). Binary units
 * only (GiB = GB = G = 1024³), as ZFS and the TrueNAS UI use. Returns undefined when it can't be read.
 */
export function parseSize(text: string): number | null | undefined {
	const s = text.trim().toLowerCase().replace(/\s+/g, '');
	if (s === '' || s === 'none' || s === '0') return null;
	const m = /^(\d+(?:\.\d+)?)(b|k|m|g|t|p)?(?:i?b)?$/.exec(s);
	if (!m) return undefined;
	const bytes = Math.round(Number(m[1]) * UNITS[m[2] ?? 'b']!);
	return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined;
}

/** Bytes as an editable text: the largest binary unit that keeps it exact-looking, e.g. 805306368000 → "750 GiB". */
export function sizeText(bytes: number | null): string {
	if (!bytes) return '';
	const names = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
	let unit = 0;
	let value = bytes;
	while (unit < names.length - 1 && value >= 1024 && Number.isInteger(value / 1024)) {
		value /= 1024;
		unit++;
	}
	return `${value} ${names[unit]}`;
}

/** The units the size fields offer. */
export const SIZE_UNITS = ['GiB', 'TiB'] as const;
export type SizeUnit = (typeof SIZE_UNITS)[number];
const UNIT_BYTES: Record<SizeUnit, number> = { GiB: 1024 ** 3, TiB: 1024 ** 4 };

/** Bytes as an amount and a unit for the form: TiB for a whole number of TiB, else GiB (with decimals when it is not a whole GiB). */
export function splitSize(bytes: number | null): { amount: string; unit: SizeUnit } {
	if (!bytes) return { amount: '', unit: 'GiB' };
	if (bytes >= UNIT_BYTES.TiB && bytes % UNIT_BYTES.TiB === 0) return { amount: String(bytes / UNIT_BYTES.TiB), unit: 'TiB' };
	// Up to three decimals, trailing zeros dropped.
	return { amount: String(Number((bytes / UNIT_BYTES.GiB).toFixed(3))), unit: 'GiB' };
}

/** An amount and a unit from the form as bytes. Empty or 0 is none (null); undefined when it can't be read. */
export function joinSize(amount: string, unit: SizeUnit): number | null | undefined {
	const a = amount.trim().replace(',', '.');
	if (a === '' || a === '0') return null;
	if (!/^[0-9]+([.][0-9]+)?$/.test(a)) return undefined;
	const bytes = Math.round(Number(a) * UNIT_BYTES[unit]);
	return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined;
}
