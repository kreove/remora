/**
 * What the dataset editor shows and may change. Pure and shared by the server (which checks
 * every request again) and the browser form.
 */
import type { AppHold } from './app-mounts.ts';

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
}

export type ChoiceKey = 'compression' | 'atime' | 'readonly' | 'snapdir';

export const CHOICES: Record<ChoiceKey, readonly string[]> = {
	compression: ['INHERIT', 'OFF', 'LZ4', 'ZSTD', 'GZIP', 'ZLE'],
	atime: ['INHERIT', 'ON', 'OFF'],
	readonly: ['INHERIT', 'ON', 'OFF'],
	snapdir: ['INHERIT', 'HIDDEN', 'VISIBLE', 'DISABLED']
};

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
	/** The snapshot this dataset was cloned from (dataset@snap); null when it is not a clone. */
	origin: string | null;
	settings: DatasetSettings;
	/** For settings that are inherited: what is in effect now, and where it comes from. */
	effective: Partial<Record<ChoiceKey, { value: string; from: string | null }>>;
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
