/**
 * Two things the notifier watches that the pages only show passively: how hot the disks run (and whether they report errors), and
 * how close a dataset is to its quota. Pure rules and types, shared by the server (`server/quotas.ts` reads the datasets,
 * `server/notifier.ts` turns findings into conditions) and tests.
 */
import { formatBytes } from './format.ts';

/** One disk as the watcher sees it: where it sits, how warm it is, and what ZFS counted against it. Never a serial number. */
export interface DiskFact {
	pool: string;
	/** Kernel name ("sdc") when TrueNAS knows it, else the device or vdev name. */
	name: string;
	model: string | null;
	/** HDD or SSD (null: unknown, treated as a hard disk). */
	type: string | null;
	/** °C; null when there is no reading. */
	temperature: number | null;
	readErrors: number;
	writeErrors: number;
	checksumErrors: number;
}

/** Amber and red from this temperature (°C). A hard disk runs cooler than a flash drive that is built for 70 °C. */
export const HOT_HDD = { warn: 50, bad: 55 } as const;
export const HOT_SSD = { warn: 65, bad: 70 } as const;
/** Once reported, a disk has to cool this much below the line before it counts as back to normal (stops a disk at 50 °C flapping). */
export const TEMP_MARGIN = 3;

export function tempLimits(type: string | null): { warn: number; bad: number } {
	return type?.toUpperCase() === 'SSD' ? HOT_SSD : HOT_HDD;
}

export type Level = 'warn' | 'bad';

/**
 * Amber, red or nothing for a temperature. `held` is the level already reported for it: that level (and the ones below it) only
 * ends once the disk is `TEMP_MARGIN` below its line, but a new, higher level still starts exactly at its line.
 */
export function tempLevel(type: string | null, temperature: number | null, held: Level | null = null): Level | null {
	if (temperature === null || !(temperature > 0)) return null;
	const { warn, bad } = tempLimits(type);
	if (temperature >= bad - (held === 'bad' ? TEMP_MARGIN : 0)) return 'bad';
	if (temperature >= warn - (held ? TEMP_MARGIN : 0)) return 'warn';
	return null;
}

/** One quota on one dataset: how much counts against it and the levels at which TrueNAS (and so Remora) warns. */
export interface QuotaRow {
	dataset: string;
	/** `quota` counts the dataset and everything below it, snapshots included; `refquota` only what the dataset itself refers to. */
	kind: 'quota' | 'refquota';
	limit: number;
	used: number;
	/** Percent (1-100). 0 in TrueNAS switches that level off; here it is null. */
	warnAt: number | null;
	criticalAt: number | null;
}

/** What TrueNAS uses when a dataset and its parents set no level. */
export const DEFAULT_QUOTA_WARNING = 80;
export const DEFAULT_QUOTA_CRITICAL = 95;
/** Percentage points a quota has to drop below its level before it counts as back to normal. */
export const QUOTA_MARGIN = 2;

export function quotaPercent(row: Pick<QuotaRow, 'limit' | 'used'>): number {
	return row.limit > 0 ? (row.used / row.limit) * 100 : 0;
}

/** Amber, red or nothing for a quota; `held` as for `tempLevel`. */
export function quotaLevel(row: QuotaRow, held: Level | null = null): Level | null {
	const pct = quotaPercent(row);
	if (row.criticalAt !== null && pct >= row.criticalAt - (held === 'bad' ? QUOTA_MARGIN : 0)) return 'bad';
	if (row.warnAt !== null && pct >= row.warnAt - (held ? QUOTA_MARGIN : 0)) return 'warn';
	return null;
}

export const QUOTA_KIND_TEXT = { quota: 'quota', refquota: 'quota for the dataset itself' } as const;

export function describeQuota(row: QuotaRow): string {
	return `${row.dataset} has used ${Math.floor(quotaPercent(row))}% of its ${QUOTA_KIND_TEXT[row.kind]} (${formatBytes(row.used)} of ${formatBytes(row.limit)}).`;
}

/** What an error count on a disk says, "2 read, 0 write and 1 checksum errors". */
export function errorText(d: Pick<DiskFact, 'readErrors' | 'writeErrors' | 'checksumErrors'>): string {
	return `${d.readErrors} read, ${d.writeErrors} write and ${d.checksumErrors} checksum errors`;
}
