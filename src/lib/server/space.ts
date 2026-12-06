/**
 * Turns the pool figures and every dataset's space properties into what the Space page shows (`lib/space.ts`), together
 * with the history Remora has recorded. Read defensively: a property that is missing counts as zero, never as a crash.
 */
import { changeOver, forecast, type SpaceDataset, type SpacePool, type SpaceResponse, type SpaceSample } from '../space.ts';
import { formatBytes } from '../format.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => {
	const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
	return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
/** A ZFS property is `{parsed, rawvalue, value, source}`; the number is `parsed`. */
const prop = (row: Obj, key: string): number => num(obj(row[key]).parsed) ?? 0;

interface Row {
	name: string;
	pool: string;
	type: string;
	used: number;
	available: number;
	holds: number;
	snapshots: number;
	reserved: number;
}

function toRows(rows: unknown): Row[] {
	const out: Row[] = [];
	for (const raw of arr(rows)) {
		const r = obj(raw);
		const name = typeof r.name === 'string' ? r.name : null;
		if (!name) continue;
		const used = prop(r, 'used');
		const children = prop(r, 'usedbychildren');
		out.push({
			name,
			pool: typeof r.pool === 'string' ? r.pool : name.split('/')[0]!,
			type: typeof r.type === 'string' ? r.type : 'FILESYSTEM',
			used,
			available: prop(r, 'available'),
			// What this dataset holds without the datasets below it: the pieces add up to the pool's used, no byte twice.
			holds: Math.max(0, used - children),
			snapshots: prop(r, 'usedbysnapshots'),
			reserved: prop(r, 'usedbyrefreservation')
		});
	}
	return out;
}

/** What Remora records: per pool [used, usable total, allocated, size], per dataset what it holds itself. */
export function toSample(pools: unknown, datasetRows: unknown, now = Date.now()): SpaceSample {
	const rows = toRows(datasetRows);
	const sample: SpaceSample = { t: now, pools: {}, datasets: {} };
	for (const p of arr(pools)) {
		const o = obj(p);
		const name = typeof o.name === 'string' ? o.name : null;
		const root = name ? rows.find((r) => r.name === name) : undefined;
		if (!name || !root) continue;
		sample.pools[name] = [root.used, root.used + root.available, num(o.allocated) ?? 0, num(o.size) ?? 0];
	}
	for (const r of rows) sample.datasets[r.name] = r.holds;
	return sample;
}

export interface SpaceFacts {
	pools: unknown;
	datasets: unknown;
	samples: readonly SpaceSample[];
	historyNote: string | null;
	problems?: string[];
}

export function toSpace(facts: SpaceFacts, now = Date.now()): SpaceResponse {
	const rows = toRows(facts.datasets);
	const pools: SpacePool[] = [];
	for (const p of arr(facts.pools)) {
		const o = obj(p);
		const name = typeof o.name === 'string' ? o.name : null;
		if (!name) continue;
		const mine = rows.filter((r) => r.pool === name);
		const root = mine.find((r) => r.name === name);
		if (!root) continue;
		const used = root.used;
		const left = root.available;
		const total = used + left;
		const snapshots = mine.reduce((s, r) => s + r.snapshots, 0);
		const reserved = mine.reduce((s, r) => s + r.reserved, 0);
		const history = facts.samples.filter((s) => s.pools[name]);
		const datasets: SpaceDataset[] = mine
			.map((r) => ({
				name: r.name,
				type: r.type,
				holds: r.holds,
				snapshots: Math.min(r.snapshots, r.holds),
				share: used > 0 ? r.holds / used : 0,
				change7: changeOver(facts.samples, (s) => s.datasets[r.name], r.holds, 7, now),
				change30: changeOver(facts.samples, (s) => s.datasets[r.name], r.holds, 30, now)
			}))
			.sort((a, b) => b.holds - a.holds || a.name.localeCompare(b.name));
		const points = history.map((s) => ({ t: s.t, value: s.pools[name]![0] }));
		const notes: string[] = [];
		if (used > 0) {
			const share = snapshots / used;
			if (share < 0.05) notes.push(`Snapshots are not what fills ${name}: together they hold ${formatBytes(snapshots)} (${share < 0.001 ? 'under 0.1' : (share * 100).toFixed(1)}% of what is used).`);
			else notes.push(`Snapshots together hold ${formatBytes(snapshots)} (${Math.round(share * 100)}% of what is used). Deleting them all would free up to that much.`);
		}
		if (reserved > 0) notes.push(`${formatBytes(reserved)} is held back by reservations: other datasets can't use it.`);
		const top = datasets.find((d) => d.name !== name);
		if (top && top.share >= 0.4) notes.push(`${top.name} alone holds ${Math.round(top.share * 100)}% of what is used.`);
		pools.push({
			name,
			size: num(o.size),
			allocated: num(o.allocated),
			free: num(o.free),
			used,
			left,
			total,
			snapshots,
			reserved,
			datasets,
			history: { times: points.map((x) => Math.round(x.t / 1000)), used: points.map((x) => x.value) },
			forecast: forecast(points, total, now),
			notes
		});
	}
	return { pools, recordingSince: facts.samples[0]?.t ?? null, historyNote: facts.historyNote, problems: facts.problems ?? [], readAt: now };
}
