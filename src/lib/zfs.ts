/**
 * What the ZFS page shows: each pool's health, scan (scrub/resilver), layout of vdevs and disks, pool properties and the
 * root dataset's settings. Read-only. Pure types and helpers shared by the server (which shapes the TrueNAS answers,
 * `server/zfs.ts`) and the browser.
 */
import { describeSchedule, scheduleProblem, toTaskSchedule, type TaskSchedule } from './snapshots.ts';

export interface ZfsDisk {
	/** Kernel name, e.g. "sdc". Never a serial number. */
	name: string;
	model: string | null;
	/** HDD or SSD. */
	type: string | null;
	size: number | null;
	rpm: number | null;
	bus: string | null;
	/** °C, when TrueNAS could read it. */
	temperature: number | null;
}

export interface ZfsVdev {
	name: string;
	/** RAIDZ1, MIRROR, DISK, STRIPE, … */
	type: string;
	status: string;
	guid: string;
	readErrors: number;
	writeErrors: number;
	checksumErrors: number;
	/** Bytes read and written since the pool was imported. */
	bytesRead: number | null;
	bytesWritten: number | null;
	/** Only on a top-level vdev. */
	size: number | null;
	allocated: number | null;
	fragmentation: number | null;
	ashift: number | null;
	disk: ZfsDisk | null;
	/** The device (sdc1) a disk vdev sits on, when TrueNAS says. */
	device: string | null;
	children: ZfsVdev[];
}

export type VdevRole = 'data' | 'log' | 'cache' | 'spare' | 'special' | 'dedup';

export interface ZfsScan {
	/** SCRUB, RESILVER, … */
	kind: string;
	/** SCANNING, FINISHED, CANCELED, … */
	state: string;
	percentage: number | null;
	startedAt: number | null;
	endedAt: number | null;
	errors: number;
	bytesProcessed: number | null;
	bytesToProcess: number | null;
	secondsLeft: number | null;
}

/** A scrub schedule's cron fields: minute, hour, day of the month, month, day of the week (1 = Monday, 7 = Sunday). */
export type ScrubCron = Pick<TaskSchedule, 'minute' | 'hour' | 'dom' | 'month' | 'dow'>;

export interface ZfsScrubSchedule {
	/** TrueNAS's id for the schedule (what an edit refers to). */
	id: number | null;
	description: string;
	/** The cron fields as TrueNAS stores them, day names turned into numbers. */
	cron: ScrubCron;
	enabled: boolean;
	/** Days TrueNAS waits between scrubs before it runs one. */
	thresholdDays: number;
	/** In words, e.g. "weekly on Sun at 00:00". */
	when: string;
}

export interface ZfsSetting {
	key: string;
	label: string;
	/** As TrueNAS shows it ("LZ4", "128K", "–" when unset). */
	value: string;
	/** Where the value comes from. */
	source: 'local' | 'inherited' | 'default' | 'none';
}

export interface ZfsNote {
	tone: 'bad' | 'warn' | 'info';
	text: string;
}

export interface ZfsPool {
	id: number;
	name: string;
	guid: string;
	path: string | null;
	status: string;
	statusCode: string | null;
	statusDetail: string | null;
	healthy: boolean;
	warning: boolean;
	size: number | null;
	allocated: number | null;
	free: number | null;
	freeing: number | null;
	/** Percent. */
	fragmentation: number | null;
	autotrim: string;
	/** False when TrueNAS says newer ZFS feature flags are on offer for the pool (the "upgrade" notice); null when it did not say. */
	upgraded: boolean | null;
	dedupTableSize: number | null;
	dedupTableQuota: string | null;
	/** True while TrueNAS is expanding the pool. */
	expanding: boolean;
	scan: ZfsScan | null;
	scrub: ZfsScrubSchedule | null;
	groups: Array<{ role: VdevRole; vdevs: ZfsVdev[] }>;
	/** Settings of the pool's root dataset: what new datasets inherit. */
	settings: ZfsSetting[];
	/** What the root dataset's space is used for. */
	usage: Array<{ key: string; label: string; bytes: number | null }>;
	notes: ZfsNote[];
}

export interface ZfsResponse {
	pools: ZfsPool[];
	/** Reading a part failed: what, and why. The rest is still shown. */
	problems: string[];
	readAt: number;
}

export const VDEV_ROLES: ReadonlyArray<{ role: VdevRole; label: string; hint: string }> = [
	{ role: 'data', label: 'Data', hint: 'where the data lives' },
	{ role: 'special', label: 'Metadata (special)', hint: 'metadata and small blocks, on fast disks' },
	{ role: 'dedup', label: 'Dedup', hint: 'the deduplication table' },
	{ role: 'log', label: 'Log (SLOG)', hint: 'speeds up synchronous writes' },
	{ role: 'cache', label: 'Cache (L2ARC)', hint: 'second-level read cache' },
	{ role: 'spare', label: 'Spares', hint: 'take over when a disk fails' }
];

/** How many disks of a top-level vdev may fail before data is lost; null when it can't be said. */
export function redundancy(vdev: Pick<ZfsVdev, 'type' | 'children'>): number | null {
	const t = vdev.type.toUpperCase();
	const raidz = /^RAIDZ([123])$/.exec(t);
	if (raidz) return Number(raidz[1]);
	if (t === 'MIRROR') return Math.max(0, vdev.children.length - 1);
	if (t === 'DISK' || t === 'STRIPE' || t === 'FILE') return 0;
	return null;
}

/** "RAIDZ1 · 5 disks · 1 may fail" for one top-level data vdev. */
export function describeVdev(vdev: Pick<ZfsVdev, 'type' | 'children'>): string {
	const disks = vdev.children.length || 1;
	const r = redundancy(vdev);
	const fail = r === null ? '' : r === 0 ? ' · no redundancy' : ` · ${r} may fail`;
	return `${vdev.type} · ${disks} disk${disks === 1 ? '' : 's'}${fail}`;
}

/** The ashift values (sector size as a power of two) in use, e.g. "12 (4 KiB)". */
export function ashiftText(values: ReadonlyArray<number | null>): string {
	const set = [...new Set(values.filter((v): v is number => typeof v === 'number' && v > 0))].sort((a, b) => a - b);
	return set.length ? set.map((v) => `${v} (${2 ** v >= 1024 ? `${2 ** v / 1024} KiB` : `${2 ** v} B`})`).join(', ') : '–';
}

export function scrubScheduleText(s: ZfsScrubSchedule | null): string {
	if (!s) return 'No scrub scheduled';
	return `${s.enabled ? '' : 'Switched off · '}${s.when} (waits ${s.thresholdDays} days between scrubs)`;
}

export function scanText(scan: ZfsScan | null, now = Date.now()): string {
	if (!scan) return 'No scrub or resilver recorded since this pool was imported.';
	const what = scan.kind === 'SCRUB' ? 'Scrub' : scan.kind === 'RESILVER' ? 'Resilver' : scan.kind.toLowerCase();
	if (scan.state === 'SCANNING') return `${what} running${scan.percentage !== null ? ` · ${scan.percentage.toFixed(0)}%` : ''}`;
	const ago = scan.endedAt ? `${Math.max(0, Math.round((now - scan.endedAt) / 86_400_000))} days ago` : 'time unknown';
	const verb = scan.state === 'FINISHED' ? 'finished' : scan.state.toLowerCase();
	return `${what} ${verb} ${ago}, ${scan.errors} error${scan.errors === 1 ? '' : 's'}`;
}

/** The disks (leaves) anywhere in a vdev tree. */
export function leaves(vdevs: readonly ZfsVdev[]): ZfsVdev[] {
	return vdevs.flatMap((v) => (v.children.length ? leaves(v.children) : [v]));
}

/** A scrub this many days later than the pool's own threshold is worth a note. */
const SCRUB_LATE_GRACE_DAYS = 14;

/** What deserves a look on a pool. Facts only. */
export function poolNotes(pool: Omit<ZfsPool, 'notes'>, now = Date.now(), skip: { scrubSchedule?: boolean; upgrade?: boolean } = {}): ZfsNote[] {
	const notes: ZfsNote[] = [];
	if (pool.status !== 'ONLINE') notes.push({ tone: 'bad', text: `The pool is ${pool.status}${pool.statusDetail ? `: ${pool.statusDetail}` : '.'}` });
	else if (!pool.healthy || pool.warning) notes.push({ tone: 'warn', text: pool.statusDetail ?? 'TrueNAS reports a warning on this pool.' });

	for (const leaf of pool.groups.flatMap((g) => leaves(g.vdevs))) {
		const who = leaf.disk?.name ?? leaf.device ?? leaf.name;
		const errors = leaf.readErrors + leaf.writeErrors + leaf.checksumErrors;
		if (errors > 0) notes.push({ tone: 'warn', text: `${who}: ${leaf.readErrors} read, ${leaf.writeErrors} write and ${leaf.checksumErrors} checksum errors.` });
		if (!['ONLINE', 'AVAIL', 'INUSE'].includes(leaf.status)) notes.push({ tone: 'bad', text: `${who} is ${leaf.status}.` });
	}

	for (const v of pool.groups.find((g) => g.role === 'data')?.vdevs ?? []) {
		if (redundancy(v) === 0) notes.push({ tone: 'warn', text: `${v.name} has no redundancy: one failed disk loses the pool.` });
	}

	const scan = pool.scan;
	if (scan?.state === 'SCANNING') notes.push({ tone: 'info', text: `${scanText(scan, now)}.` });
	else if (scan && scan.errors > 0) notes.push({ tone: 'bad', text: `The last ${scan.kind.toLowerCase()} found ${scan.errors} error${scan.errors === 1 ? '' : 's'}.` });
	if (skip.scrubSchedule) {
		// the pool's schedule is not known here (the boot pool): only how long ago the last scrub was could say anything, and that is not judged
	} else if (!pool.scrub) notes.push({ tone: 'warn', text: 'No scrub is scheduled for this pool.' });
	else if (!pool.scrub.enabled) notes.push({ tone: 'warn', text: 'The scrub schedule is switched off.' });
	else if (scan && scan.kind === 'SCRUB' && scan.state !== 'SCANNING' && scan.endedAt) {
		const days = (now - scan.endedAt) / 86_400_000;
		if (days > pool.scrub.thresholdDays + SCRUB_LATE_GRACE_DAYS) notes.push({ tone: 'warn', text: `The last scrub finished ${Math.round(days)} days ago.` });
	}

	if (pool.upgraded === false && !skip.upgrade) notes.push({ tone: 'info', text: 'Newer ZFS feature flags are available for this pool. Upgrading is one way: an older TrueNAS can no longer import the pool.' });
	if (pool.settings.find((s) => s.key === 'sync')?.value.toUpperCase() === 'DISABLED') {
		notes.push({ tone: 'warn', text: 'Sync writes are disabled on the pool: recent writes can be lost if the power fails. Datasets inherit this unless they set their own.' });
	}
	if (pool.fragmentation !== null && pool.fragmentation >= 50) notes.push({ tone: 'warn', text: `Free space is ${pool.fragmentation}% fragmented.` });
	return notes;
}

/** What TrueNAS creates for a pool on its own: Sundays at 00:00, at most every 35 days. */
export const DEFAULT_SCRUB_CRON: ScrubCron = { minute: '0', hour: '0', dom: '*', month: '*', dow: '7' };
export const DEFAULT_SCRUB_THRESHOLD = 35;
export const MAX_SCRUB_THRESHOLD = 365;
export const MAX_SCRUB_DESCRIPTION = 200;

/** Numbers without leading zeros, so TrueNAS's "00" and a form's 0 are the same thing when two schedules are compared. */
const plain = (field: string) => field.replace(/\d+/g, (d) => String(Number(d)));

/** The five cron fields of a schedule as TrueNAS or a form gave it (day names become numbers, Sunday is 7, "00" is 0). */
export function toScrubCron(raw: unknown): ScrubCron {
	const { minute, hour, dom, month, dow } = toTaskSchedule(raw);
	return { minute: plain(minute), hour: plain(hour), dom: plain(dom), month: plain(month), dow: plain(dow) };
}

/** Why a scrub schedule is wrong, or null. */
export function scrubCronProblem(cron: ScrubCron): string | null {
	return scheduleProblem({ ...cron, begin: '00:00', end: '23:59' });
}

/** Why the days between scrubs is wrong, or null. */
export function scrubThresholdProblem(days: unknown): string | null {
	return typeof days === 'number' && Number.isInteger(days) && days >= 1 && days <= MAX_SCRUB_THRESHOLD ? null : `A whole number of days from 1 to ${MAX_SCRUB_THRESHOLD}.`;
}

export function scrubScheduleFrom(row: { id?: unknown; description?: unknown; enabled?: unknown; threshold?: unknown; schedule?: unknown }): ZfsScrubSchedule {
	const threshold = Number(row.threshold);
	return { id: typeof row.id === 'number' && Number.isSafeInteger(row.id) ? row.id : null, description: typeof row.description === 'string' ? row.description : '', cron: toScrubCron(row.schedule), enabled: row.enabled !== false, thresholdDays: Number.isFinite(threshold) && threshold > 0 ? threshold : 35, when: describeSchedule(row.schedule) };
}
