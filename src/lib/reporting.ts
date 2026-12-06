/**
 * The Monitoring page (TrueNAS calls it Reporting): history of CPU, memory, load, network, disk I/O and temperatures.
 * Pure types and helpers shared by the server (`server/reporting.ts`, which reads TrueNAS's graph data and puts every
 * series on one time grid) and the browser (the charts).
 */

export const RANGES = ['HOUR', 'DAY', 'WEEK', 'MONTH', 'YEAR'] as const;
export type Range = (typeof RANGES)[number];

export const RANGE_LABELS: Record<Range, string> = { HOUR: 'Last hour', DAY: 'Last day', WEEK: 'Last week', MONTH: 'Last month', YEAR: 'Last year' };

export function isRange(v: unknown): v is Range {
	return typeof v === 'string' && (RANGES as readonly string[]).includes(v);
}

/** The groups the page loads separately, so each part appears when it is ready. */
export const GROUPS = ['system', 'network', 'disks'] as const;
export type Group = (typeof GROUPS)[number];

export function isGroup(v: unknown): v is Group {
	return typeof v === 'string' && (GROUPS as readonly string[]).includes(v);
}

/** What a series is measured in; the browser formats from this. All values are in the base unit (bytes, bits, °C, %). */
export type ReportUnit = 'percent' | 'bytes' | 'bytesPerSec' | 'bitsPerSec' | 'celsius' | 'load';

export interface ReportSeries {
	key: string;
	label: string;
	/** One value per point of the response's time grid; null where TrueNAS has no data. */
	values: Array<number | null>;
}

export interface ReportStat {
	key: string;
	/** The latest value, and the average, lowest and highest over the whole range (from TrueNAS, not the thinned points). */
	now: number | null;
	mean: number | null;
	min: number | null;
	max: number | null;
}

export interface ReportChart {
	id: string;
	title: string;
	unit: ReportUnit;
	series: ReportSeries[];
	stats: ReportStat[];
}

export interface ReportDisk {
	name: string;
	model: string | null;
	type: string | null;
	size: number | null;
}

export interface ReportResponse {
	range: Range;
	group: Group;
	/** Seconds since the epoch: the first point, the last, and the seconds between points. */
	start: number;
	end: number;
	step: number;
	/** One timestamp (seconds) per point. */
	times: number[];
	charts: ReportChart[];
	/** Group `network`: interface names in the order to offer them. */
	interfaces?: string[];
	/** Group `disks`: the disks the charts are for. */
	disks?: ReportDisk[];
	/** Group `system`: seconds the system has been up. */
	uptime?: number | null;
	/** Parts that could not be read (the rest is still shown). */
	problems: string[];
	readAt: number;
}

/** How many points a chart gets. A browser chart gains nothing from more, and a year of per-second data is megabytes. */
export const POINTS = 240;

/**
 * Puts raw points `[time, v1, v2, …]` on a grid of `count` buckets between `start` and `end` (seconds) and averages what falls
 * in each bucket. Column `index` (1-based, 0 is the time) is the one read. Empty buckets are null, so a gap stays a gap.
 */
export function bucketize(rows: ReadonlyArray<ReadonlyArray<unknown>>, index: number, start: number, end: number, count = POINTS): Array<number | null> {
	const sums = new Array<number>(count).fill(0);
	const counts = new Array<number>(count).fill(0);
	const span = end - start;
	if (!(span > 0) || count < 1) return new Array<number | null>(Math.max(0, count)).fill(null);
	for (const row of rows) {
		const t = Number(row[0]);
		const v = row[index];
		if (!Number.isFinite(t) || typeof v !== 'number' || !Number.isFinite(v)) continue;
		const i = Math.min(count - 1, Math.floor(((t - start) / span) * count));
		if (i < 0) continue;
		sums[i]! += v;
		counts[i]!++;
	}
	return sums.map((s, i) => (counts[i]! > 0 ? s / counts[i]! : null));
}

/**
 * A series sampled less often than the grid (disk temperatures every 5 minutes on a one-hour chart) leaves empty buckets between its
 * points, which would draw as dots with no line. Fills runs of at most `maxGap` empty buckets between two readings in a straight line;
 * a longer run (the box was off, a sensor gone) stays a gap.
 */
export function bridgeGaps(values: ReadonlyArray<number | null>, maxGap: number): Array<number | null> {
	const out = [...values];
	let prev = -1;
	for (let i = 0; i < out.length; i++) {
		if (out[i] === null) continue;
		const gap = i - prev - 1;
		if (prev >= 0 && gap > 0 && gap <= maxGap) {
			const a = out[prev]!;
			const b = out[i]!;
			for (let k = 1; k <= gap; k++) out[prev + k] = a + ((b - a) * k) / (gap + 1);
		}
		prev = i;
	}
	return out;
}

/** Seconds between the readings of a series (the middle gap, so a few odd ones don't matter). */
export function sampleInterval(rows: ReadonlyArray<ReadonlyArray<unknown>>): number | null {
	const gaps: number[] = [];
	for (let i = 1; i < rows.length && gaps.length < 60; i++) {
		const d = Number(rows[i]![0]) - Number(rows[i - 1]![0]);
		if (d > 0) gaps.push(d);
	}
	if (!gaps.length) return null;
	return gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)]!;
}

/** Timestamps (seconds) of a bucket grid: the middle of each bucket. */
export function gridTimes(start: number, end: number, count = POINTS): number[] {
	const step = (end - start) / count;
	return Array.from({ length: count }, (_, i) => Math.round(start + step * (i + 0.5)));
}

/** "Nice" axis ticks from `min` to `max`: about `target` of them at 1, 2, 2.5 or 5 times a power of ten. */
export function niceTicks(min: number, max: number, target = 5): number[] {
	if (!Number.isFinite(min) || !Number.isFinite(max)) return [0];
	if (max <= min) max = min + 1;
	const raw = (max - min) / Math.max(1, target);
	const pow = 10 ** Math.floor(Math.log10(raw));
	const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow;
	const first = Math.ceil(min / step - 1e-9) * step;
	const out: number[] = [];
	for (let v = first; v <= max + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)) + 0);
	return out;
}

/** Axis ticks for sizes: 1, 2, 4, 8 … times a power of 1024, so a tick reads 8 GiB and not 23.3 GiB. */
export function niceBinaryTicks(min: number, max: number, target = 5): number[] {
	if (!Number.isFinite(min) || !Number.isFinite(max)) return [0];
	if (max <= min) max = min + 1;
	const raw = (max - min) / Math.max(1, target);
	let unit = 1;
	while (unit * 1024 <= raw) unit *= 1024;
	const step = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024].map((m) => m * unit).find((s) => s >= raw) ?? unit * 1024;
	const out: number[] = [];
	for (let v = Math.ceil(min / step - 1e-9) * step; v <= max + step * 1e-9; v += step) out.push(v + 0);
	return out;
}

const MIN = 60;
const HOUR = 3600;
const DAY = 86400;
const TICK_STEPS = [MIN, 5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 91 * DAY];

/** Time axis ticks (seconds), at round local times (whole hours, midnights, …), at most `max` of them. */
export function timeTicks(start: number, end: number, max = 6, tzOffsetSeconds = -new Date().getTimezoneOffset() * 60): number[] {
	const span = end - start;
	if (!(span > 0)) return [];
	const step = TICK_STEPS.find((s) => span / s <= max) ?? 91 * DAY;
	const first = Math.ceil((start + tzOffsetSeconds) / step) * step - tzOffsetSeconds;
	const out: number[] = [];
	for (let t = first; t <= end; t += step) out.push(t);
	return out;
}

const p2 = (n: number) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A tick label that fits the range: the clock for short ranges, the date for long ones. */
export function tickLabel(seconds: number, range: Range): string {
	const d = new Date(seconds * 1000);
	if (range === 'HOUR') return `${p2(d.getHours())}:${p2(d.getMinutes())}`;
	if (range === 'DAY') return d.getHours() === 0 && d.getMinutes() === 0 ? `${d.getDate()} ${MONTHS[d.getMonth()]}` : `${p2(d.getHours())}:${p2(d.getMinutes())}`;
	if (range === 'WEEK' || range === 'MONTH') return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
	return `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
}

/** The time in a tooltip: date and clock, to the minute. */
export function pointLabel(seconds: number): string {
	const d = new Date(seconds * 1000);
	return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

function scaled(v: number, units: readonly string[], base: number, digits: number): string {
	let n = Math.abs(v);
	let i = 0;
	while (n >= base && i < units.length - 1) {
		n /= base;
		i++;
	}
	const text = n >= 100 || i === 0 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(digits);
	return `${v < 0 ? '-' : ''}${text.replace(/\.0+$/, '')} ${units[i]}`;
}

/** A value for an axis or tooltip in the unit the series is measured in. */
export function formatValue(v: number | null | undefined, unit: ReportUnit): string {
	if (v === null || v === undefined || !Number.isFinite(v)) return '–';
	switch (unit) {
		case 'percent':
			return `${v >= 10 ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, '')}%`;
		case 'bytes':
			return scaled(v, ['B', 'KiB', 'MiB', 'GiB', 'TiB'], 1024, 2);
		case 'bytesPerSec':
			return scaled(v, ['B/s', 'KiB/s', 'MiB/s', 'GiB/s'], 1024, 2);
		case 'bitsPerSec':
			return scaled(v, ['bit/s', 'kbit/s', 'Mbit/s', 'Gbit/s'], 1000, 2);
		case 'celsius':
			return `${v.toFixed(v >= 100 ? 0 : 1).replace(/\.0$/, '')} °C`;
		case 'load':
			return v.toFixed(2);
	}
}

/** How long a system has been up, e.g. "3 d 4 h". */
export function formatUptime(seconds: number | null | undefined): string {
	if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '–';
	const d = Math.floor(seconds / DAY);
	const h = Math.floor((seconds % DAY) / HOUR);
	const m = Math.floor((seconds % HOUR) / MIN);
	if (d) return `${d} d ${h} h`;
	if (h) return `${h} h ${m} min`;
	return `${m} min`;
}

/** The latest value that is not null. */
export function lastValue(values: ReadonlyArray<number | null>): number | null {
	for (let i = values.length - 1; i >= 0; i--) if (values[i] !== null && values[i] !== undefined) return values[i]!;
	return null;
}
