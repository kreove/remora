/**
 * The Space page: where a pool's space went and how fast it is filling. Pure types and helpers shared by the server
 * (which reads the datasets and keeps its own history, `server/space.ts`) and the browser.
 *
 * TrueNAS keeps no history of how full a pool was, so Remora records a small sample a few times a day (`SpaceSample`).
 * Growth and the forecast come from those samples and are only as good as the time Remora has been recording.
 */

const DAY_MS = 86_400_000;

/** What Remora records each time: per pool [used, usable total, allocated (raw), size (raw)], per dataset what it holds itself. */
export interface SpaceSample {
	/** Epoch ms. */
	t: number;
	pools: Record<string, [number, number, number, number]>;
	/** Bytes the dataset holds without its children (its own data, its snapshots and what it reserves). They add up to the pool's used. */
	datasets: Record<string, number>;
}

export interface SpaceDataset {
	name: string;
	type: string;
	/** Own data plus its own snapshots plus reservations: not counting datasets below it, so rows never add a byte twice. */
	holds: number;
	/** Of `holds`, what only its snapshots keep (freed if all of them were deleted). */
	snapshots: number;
	/** Fraction of the pool's used space. */
	share: number;
	/** Change in `holds` over the last 7 and 30 days; null when Remora has not been recording that long. */
	change7: number | null;
	change30: number | null;
}

export type ForecastState = 'ok' | 'flat' | 'shrinking' | 'too-little';

export interface SpaceForecast {
	state: ForecastState;
	/** Bytes per day, straight-line fit over `days` days. */
	perDay: number | null;
	days: number;
	/** Days until the usable space is used up at that rate. */
	daysLeft: number | null;
	/** Epoch ms of that day. */
	fullAt: number | null;
}

export interface SpacePool {
	name: string;
	/** Raw disk space, as the pool reports it (parity included). */
	size: number | null;
	allocated: number | null;
	free: number | null;
	/** What datasets can use: used and left, as ZFS counts after parity and its own reserve. */
	used: number;
	left: number;
	total: number;
	/** Sum of the snapshots' space over all datasets. */
	snapshots: number;
	/** Space held back by reservations that nothing else can use. */
	reserved: number;
	datasets: SpaceDataset[];
	/** Used space over time, one point per recorded sample. */
	history: { times: number[]; used: number[] };
	forecast: SpaceForecast;
	notes: string[];
}

export interface SpaceResponse {
	pools: SpacePool[];
	/** Epoch ms of the first sample Remora has, null when it has none. */
	recordingSince: number | null;
	/** Why the history can't be kept across restarts (no file, or the file can't be written). */
	historyNote: string | null;
	problems: string[];
	readAt: number;
}

/** The longest stretch a forecast looks back, and the least it needs. */
export const FORECAST_DAYS = 30;
const FORECAST_MIN_POINTS = 3;
const FORECAST_MIN_SPAN_DAYS = 2;
/** Growth smaller than this share of the pool a day counts as not growing. */
const FLAT_PER_DAY = 0.00005;

export interface Point {
	t: number;
	value: number;
}

/**
 * A straight line through the points of the last `FORECAST_DAYS` days (least squares) and when it reaches `total`.
 * `now` and the points are epoch ms. Says "too little" until there are three points over at least two days.
 */
export function forecast(points: readonly Point[], total: number, now: number): SpaceForecast {
	const recent = points.filter((p) => p.t >= now - FORECAST_DAYS * DAY_MS && p.t <= now);
	const span = recent.length ? (recent[recent.length - 1]!.t - recent[0]!.t) / DAY_MS : 0;
	const days = Math.round(span * 10) / 10;
	if (recent.length < FORECAST_MIN_POINTS || span < FORECAST_MIN_SPAN_DAYS || !(total > 0)) return { state: 'too-little', perDay: null, days, daysLeft: null, fullAt: null };
	// Fit in days since the first point, so the numbers stay small.
	const t0 = recent[0]!.t;
	const xs = recent.map((p) => (p.t - t0) / DAY_MS);
	const ys = recent.map((p) => p.value);
	const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
	const mx = mean(xs);
	const my = mean(ys);
	let num = 0;
	let den = 0;
	for (let i = 0; i < xs.length; i++) {
		num += (xs[i]! - mx) * (ys[i]! - my);
		den += (xs[i]! - mx) ** 2;
	}
	const perDay = den > 0 ? num / den : 0;
	if (Math.abs(perDay) < total * FLAT_PER_DAY) return { state: 'flat', perDay, days, daysLeft: null, fullAt: null };
	if (perDay < 0) return { state: 'shrinking', perDay, days, daysLeft: null, fullAt: null };
	const latest = recent[recent.length - 1]!.value;
	const daysLeft = Math.max(0, (total - latest) / perDay);
	return { state: 'ok', perDay, days, daysLeft, fullAt: now + daysLeft * DAY_MS };
}

/**
 * How much a value changed over the last `days` days: from the newest sample taken at or before that far back (if it is not much
 * older), otherwise from the first sample after it. Null when the history does not reach back at least 70% of the way (a
 * "30 day change" from two days of data would mislead).
 */
export function changeOver(samples: readonly SpaceSample[], read: (s: SpaceSample) => number | undefined, current: number, days: number, now: number): number | null {
	const cutoff = now - days * DAY_MS;
	let before: SpaceSample | undefined;
	for (const s of samples) if (s.t <= cutoff) before = s;
	const base = before && now - before.t <= days * DAY_MS * 1.25 ? before : samples.find((s) => s.t >= cutoff);
	if (!base || now - base.t < days * DAY_MS * 0.7) return null;
	return current - (read(base) ?? 0);
}

/** "about 4 months", "11 days", "more than 5 years": a time left in words. */
export function describeDays(days: number): string {
	if (days < 1) return 'less than a day';
	if (days < 14) return `${Math.round(days)} day${Math.round(days) === 1 ? '' : 's'}`;
	if (days < 60) return `about ${Math.round(days / 7)} weeks`;
	if (days < 365 * 2) return `about ${Math.round(days / 30.4)} months`;
	if (days < 365 * 5) return `about ${(days / 365).toFixed(1).replace(/\.0$/, '')} years`;
	return 'more than 5 years';
}
