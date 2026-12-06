/**
 * The Monitoring page's data: which graphs to ask TrueNAS for in each group, and how the answers become charts on one shared
 * time grid (`lib/reporting.ts`). TrueNAS names a disk graph with an identifier that contains the drive's serial number; it is
 * used only to ask and never leaves this module (`diskName`, the charts and the response carry the kernel name, e.g. "sdc").
 */
import type { ReportingRequest } from './queries.ts';
import {
	bridgeGaps,
	bucketize,
	gridTimes,
	lastValue,
	POINTS,
	sampleInterval,
	type Group,
	type ReportChart,
	type ReportDisk,
	type ReportResponse,
	type ReportSeries,
	type ReportStat,
	type ReportUnit,
	type Range
} from '../reporting.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** What the box has: interface names and its disks (kernel name → TrueNAS's identifier, kept private). */
export interface ReportingIndex {
	interfaces: string[];
	disks: Array<{ name: string; identifier: string; type: string | null }>;
	/** Whether a graph exists at all (a VM has no CPU temperature, for instance). */
	has: ReadonlySet<string>;
	/** TrueNAS's identifier for each disk's temperature graph, by kernel name (private, like the disk identifiers). */
	tempIds: ReadonlyMap<string, string>;
}

/** "sdi | Type: HDD | Model: … | Serial: …" → the name and the type. Nothing else is read from it. */
export function parseDiskIdentifier(id: string): { name: string; type: string | null } {
	const parts = id.split(' | ');
	const type = parts.find((p) => p.startsWith('Type: '))?.slice('Type: '.length).trim() || null;
	return { name: (parts[0] ?? id).trim(), type };
}

export function toReportingIndex(graphs: unknown): ReportingIndex {
	const rows = arr(graphs).map(obj);
	const ids = (name: string): string[] => arr(rows.find((g) => g.name === name)?.identifiers).filter((x): x is string => typeof x === 'string');
	const disks = ids('disk').map((identifier) => ({ identifier, ...parseDiskIdentifier(identifier) }));
	const tempIds = new Map(ids('disktemp').map((identifier) => [parseDiskIdentifier(identifier).name, identifier]));
	return {
		interfaces: ids('interface'),
		disks: disks.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).map((d) => ({ name: d.name, identifier: d.identifier, type: d.type })),
		has: new Set(rows.map((g) => String(g.name))),
		tempIds
	};
}

/** The graphs to ask for in one group. */
export function requestsFor(group: Group, index: ReportingIndex): ReportingRequest[] {
	if (group === 'system') {
		const names: ReportingRequest['name'][] = ['cpu', 'cputemp', 'memory', 'arcsize', 'load', 'uptime'];
		return names.filter((n) => index.has.has(n)).map((name) => ({ name }));
	}
	if (group === 'network') return index.interfaces.map((identifier) => ({ name: 'interface', identifier }));
	return index.disks.flatMap((d) => [
		{ name: 'disk' as const, identifier: d.identifier },
		...(index.has.has('disktemp') ? [{ name: 'disktemp' as const, identifier: index.tempIds.get(d.name) ?? d.identifier }] : [])
	]);
}

interface Result {
	name: string;
	identifier: string | null;
	legend: string[];
	data: unknown[][];
	start: number;
	end: number;
	aggregations: { min: Obj; mean: Obj; max: Obj } | null;
}

function toResults(raw: unknown): Result[] {
	return arr(raw).map((r) => {
		const o = obj(r);
		const agg = o.aggregations ? obj(o.aggregations) : null;
		return {
			name: String(o.name ?? ''),
			identifier: typeof o.identifier === 'string' ? o.identifier : null,
			legend: arr(o.legend).map(String),
			data: arr(o.data).filter(Array.isArray) as unknown[][],
			start: num(o.start) ?? 0,
			end: num(o.end) ?? 0,
			aggregations: agg ? { min: obj(agg.min), mean: obj(agg.mean), max: obj(agg.max) } : null
		};
	});
}

interface Column {
	key: string;
	label: string;
	/** The legend name in the TrueNAS answer. */
	source: string;
	/** Multiplies the value into the base unit (KiB/s → B/s). */
	factor?: number;
	/** A reading of 0 or less means "no sensor" (an SSD without a temperature gauge reports 0 °C), not a real value. */
	positiveOnly?: boolean;
}

function column(r: Result | undefined, col: Column, grid: { start: number; end: number }): { series: ReportSeries; stat: ReportStat } | null {
	if (!r) return null;
	const at = r.legend.indexOf(col.source);
	if (at < 1) return null;
	const f = col.factor ?? 1;
	const scale = (v: number | null) => (v === null || (col.positiveOnly && v <= 0) ? null : v * f);
	const raw = bucketize(r.data, at, grid.start, grid.end);
	// Readings further apart than a bucket leave holes: bridge up to two reading intervals, so the line is drawn
	const bucket = (grid.end - grid.start) / POINTS;
	const every = sampleInterval(r.data);
	const values = (every && every > bucket ? bridgeGaps(raw, Math.ceil((2 * every) / bucket)) : raw).map(scale);
	const last = r.data.at(-1)?.[at];
	return {
		series: { key: col.key, label: col.label, values },
		stat: {
			key: col.key,
			now: scale(typeof last === 'number' ? last : lastValue(values)),
			mean: scale(num(r.aggregations?.mean[col.source])),
			min: scale(num(r.aggregations?.min[col.source])),
			max: scale(num(r.aggregations?.max[col.source]))
		}
	};
}

function chart(id: string, title: string, unit: ReportUnit, parts: Array<{ series: ReportSeries; stat: ReportStat } | null>): ReportChart | null {
	const ok = parts.filter((p): p is { series: ReportSeries; stat: ReportStat } => p !== null);
	if (!ok.length) return null;
	return { id, title, unit, series: ok.map((p) => p.series), stats: ok.map((p) => p.stat) };
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Coolest, average and hottest disk at each point: nine lines would say less than three. */
export function temperatureSpread(perDisk: ReportChart[]): ReportChart | null {
	const series = perDisk.map((c) => c.series[0]?.values ?? []);
	if (!series.length) return null;
	const n = Math.max(...series.map((s) => s.length));
	const pick = (f: (xs: number[]) => number): Array<number | null> =>
		Array.from({ length: n }, (_, i) => {
			const xs = series.map((s) => s[i]).filter((v): v is number => typeof v === 'number');
			return xs.length ? f(xs) : null;
		});
	/** Of the plotted points. */
	const stat = (key: string, values: Array<number | null>): ReportStat => {
		const xs = values.filter((v): v is number => v !== null);
		return { key, now: lastValue(values), mean: xs.length ? mean(xs) : null, min: xs.length ? Math.min(...xs) : null, max: xs.length ? Math.max(...xs) : null };
	};
	const cool = pick((xs) => Math.min(...xs));
	const avg = pick(mean);
	const hot = pick((xs) => Math.max(...xs));
	return {
		id: 'temps',
		title: 'Disk temperatures',
		unit: 'celsius',
		series: [
			{ key: 'hot', label: 'Hottest disk', values: hot },
			{ key: 'avg', label: 'Average', values: avg },
			{ key: 'cool', label: 'Coolest disk', values: cool }
		],
		stats: [stat('hot', hot), stat('avg', avg), stat('cool', cool)]
	};
}

export interface ShapeInput {
	group: Group;
	range: Range;
	index: ReportingIndex;
	results: unknown;
	/** Models and sizes from `disk.query`, by kernel name. */
	diskInfo: ReadonlyMap<string, { model: string | null; size: number | null; type: string | null }>;
	problems?: string[];
	now?: number;
}

export function toReportResponse(input: ShapeInput): ReportResponse {
	const results = toResults(input.results);
	const starts = results.map((r) => r.start).filter((v) => v > 0);
	const ends = results.map((r) => r.end).filter((v) => v > 0);
	const start = starts.length ? Math.min(...starts) : 0;
	const end = ends.length ? Math.max(...ends) : 0;
	const grid = { start, end };
	const find = (name: string, identifier?: string) => results.find((r) => r.name === name && (identifier === undefined || r.identifier === identifier));
	const charts: ReportChart[] = [];
	const push = (c: ReportChart | null) => void (c && charts.push(c));
	const out: ReportResponse = {
		range: input.range,
		group: input.group,
		start,
		end,
		step: end > start ? (end - start) / POINTS : 0,
		times: end > start ? gridTimes(start, end) : [],
		charts,
		problems: input.problems ?? [],
		readAt: input.now ?? Date.now()
	};

	if (input.group === 'system') {
		const cpu = find('cpu');
		const cores = (cpu?.legend ?? []).filter((l) => /^cpu\d+$/.test(l));
		push(chart('cpu', 'CPU usage', 'percent', [column(cpu, { key: 'cpu', label: 'All cores', source: 'cpu' }, grid), ...cores.map((c) => column(cpu, { key: c, label: `Core ${c.slice(3)}`, source: c }, grid))]));
		push(chart('cputemp', 'CPU temperature', 'celsius', [column(find('cputemp'), { key: 'cpu', label: 'Average of the cores', source: 'cpu' }, grid)]));
		// Two charts: the cache is often ten times the free memory, and one axis would flatten the smaller line.
		push(chart('memory', 'Memory available', 'bytes', [column(find('memory'), { key: 'available', label: 'Available', source: 'available' }, grid)]));
		push(chart('arc', 'ZFS cache (ARC) size', 'bytes', [column(find('arcsize'), { key: 'arc', label: 'Cache size', source: 'size' }, grid)]));
		push(
			chart('load', 'System load', 'load', [
				column(find('load'), { key: 'short', label: '1 minute', source: 'shortterm' }, grid),
				column(find('load'), { key: 'mid', label: '5 minutes', source: 'midterm' }, grid),
				column(find('load'), { key: 'long', label: '15 minutes', source: 'longterm' }, grid)
			])
		);
		const up = find('uptime');
		out.uptime = up ? (num(up.data.at(-1)?.[up.legend.indexOf('uptime')]) ?? null) : null;
		return out;
	}

	if (input.group === 'network') {
		const nets = input.index.interfaces.map((name) =>
			chart(`net:${name}`, name, 'bitsPerSec', [
				column(find('interface', name), { key: 'received', label: 'Received', source: 'received', factor: 1000 }, grid),
				column(find('interface', name), { key: 'sent', label: 'Sent', source: 'sent', factor: 1000 }, grid)
			])
		);
		const made = nets.filter((c): c is ReportChart => c !== null);
		// Busiest first: the page opens on the interface that shows something
		const busy = (c: ReportChart) => c.stats.reduce((s, x) => s + (x.mean ?? 0), 0);
		made.sort((a, b) => busy(b) - busy(a));
		charts.push(...made);
		out.interfaces = made.map((c) => c.id.slice('net:'.length));
		return out;
	}

	const temps: ReportChart[] = [];
	const disks: ReportDisk[] = [];
	for (const d of input.index.disks) {
		const info = input.diskInfo.get(d.name);
		disks.push({ name: d.name, model: info?.model ?? null, type: info?.type ?? d.type, size: info?.size ?? null });
		push(
			chart(`io:${d.name}`, d.name, 'bytesPerSec', [
				column(find('disk', d.identifier), { key: 'reads', label: 'Read', source: 'reads', factor: 1024 }, grid),
				column(find('disk', d.identifier), { key: 'writes', label: 'Written', source: 'writes', factor: 1024 }, grid)
			])
		);
		const tc = chart(`temp:${d.name}`, d.name, 'celsius', [column(find('disktemp', input.index.tempIds.get(d.name) ?? d.identifier), { key: 'temp', label: 'Temperature', source: 'temperature_value', positiveOnly: true }, grid)]);
		if (tc) {
			temps.push(tc);
			charts.push(tc);
		}
	}
	push(temperatureSpread(temps));
	out.disks = disks;
	return out;
}
