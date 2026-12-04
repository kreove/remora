/**
 * Periodic snapshot tasks in words, and which datasets they cover. Pure functions, shared
 * by the Snapshots page and its tests.
 */
import { toEpochMs } from './format.ts';
import type { SnapshotTask } from './live.ts';
import type { Tone } from './status.ts';

// --- coverage --------------------------------------------------------------------------------

export type Coverage =
	| { kind: 'covered'; task: SnapshotTask }
	/** Under a recursive task's dataset, but listed in its `exclude`. */
	| { kind: 'excluded'; task: SnapshotTask }
	/** Only disabled tasks would cover it. */
	| { kind: 'disabled'; task: SnapshotTask }
	| { kind: 'none' };

function isAtOrBelow(dataset: string, parent: string): boolean {
	return dataset === parent || dataset.startsWith(`${parent}/`);
}

/** How a dataset is covered by periodic snapshot tasks. An enabled task wins over the rest. */
export function coverage(dataset: string, tasks: readonly SnapshotTask[]): Coverage {
	let excluded: SnapshotTask | null = null;
	let disabled: SnapshotTask | null = null;
	for (const task of tasks) {
		const root = String(task.dataset ?? '');
		if (!root) continue;
		const reaches = dataset === root || (task.recursive === true && isAtOrBelow(dataset, root));
		if (!reaches) continue;
		const isExcluded = dataset !== root && (task.exclude ?? []).some((e) => isAtOrBelow(dataset, String(e)));
		if (isExcluded) {
			excluded ??= task;
			continue;
		}
		if (task.enabled === false) {
			disabled ??= task;
			continue;
		}
		return { kind: 'covered', task };
	}
	if (excluded) return { kind: 'excluded', task: excluded };
	if (disabled) return { kind: 'disabled', task: disabled };
	return { kind: 'none' };
}

export interface Gap {
	/** Topmost dataset of the gap. */
	dataset: string;
	/** Datasets below it that share the same gap (not covered either). */
	below: number;
	coverage: Exclude<Coverage, { kind: 'covered' }>;
}

/**
 * Datasets no enabled task snapshots, folded into their topmost dataset: "minivault and 23
 * below it" rather than 24 lines. `below` counts only the uncovered datasets under it.
 */
export function coverageGaps(datasets: readonly string[], tasks: readonly SnapshotTask[]): Gap[] {
	const sorted = [...datasets].sort();
	const gaps: Gap[] = [];
	for (const name of sorted) {
		const c = coverage(name, tasks);
		if (c.kind === 'covered') continue;
		const parent = gaps.findLast((g) => isAtOrBelow(name, g.dataset));
		if (parent && parent.coverage.kind === c.kind) {
			parent.below++;
			continue;
		}
		gaps.push({ dataset: name, below: 0, coverage: c });
	}
	return gaps;
}

// --- schedule and retention ------------------------------------------------------------------

interface Schedule {
	minute?: string;
	hour?: string;
	dom?: string;
	month?: string;
	dow?: string;
	begin?: string;
	end?: string;
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const isNum = (s: string) => /^\d+$/.test(s);
const pad = (s: string) => s.padStart(2, '0');

function dayName(d: string): string {
	if (isNum(d)) return DAY_NAMES[Number(d)] ?? d;
	return d.slice(0, 1).toUpperCase() + d.slice(1, 3).toLowerCase();
}

/** A cron schedule in words, e.g. "daily at 00:00" or "hourly at :15, 08:00–18:00". */
export function describeSchedule(schedule: unknown): string {
	const s = (schedule ?? {}) as Schedule;
	const minute = s.minute ?? '0';
	const hour = s.hour ?? '*';
	const dom = s.dom ?? '*';
	const month = s.month ?? '*';
	const dow = s.dow ?? '*';
	const window = s.begin && s.end && !(s.begin === '00:00' && s.end === '23:59') ? `, ${s.begin}–${s.end}` : '';
	const at = isNum(hour) && isNum(minute) ? `at ${pad(hour)}:${pad(minute)}` : null;

	if (month === '*') {
		if (dom === '*' && dow === '*') {
			if (at) return `daily ${at}`;
			if (hour === '*' && isNum(minute)) return `hourly at :${pad(minute)}${window}`;
			const everyHours = /^\*\/(\d+)$/.exec(hour);
			if (everyHours && isNum(minute)) return `every ${everyHours[1]} hours at :${pad(minute)}${window}`;
			const everyMinutes = /^\*\/(\d+)$/.exec(minute);
			if (everyMinutes && hour === '*') return `every ${everyMinutes[1]} minutes${window}`;
		}
		if (dom === '*' && dow !== '*' && at && /^[\w,]+$/.test(dow)) return `weekly on ${dow.split(',').map(dayName).join(', ')} ${at}`;
		if (isNum(dom) && dow === '*' && at) return `monthly on day ${dom} ${at}`;
	}
	return `cron ${minute} ${hour} ${dom} ${month} ${dow}${window}`;
}

const UNITS: Record<string, [string, string]> = {
	HOUR: ['hour', 'hours'],
	DAY: ['day', 'days'],
	WEEK: ['week', 'weeks'],
	MONTH: ['month', 'months'],
	YEAR: ['year', 'years']
};

/** "2 days" from lifetime_value/lifetime_unit. */
export function describeLifetime(value: unknown, unit: unknown): string {
	const n = typeof value === 'number' ? value : NaN;
	const names = UNITS[String(unit)];
	if (!Number.isInteger(n) || n < 1 || !names) return '–';
	return `${n} ${n === 1 ? names[0] : names[1]}`;
}

// --- task state ------------------------------------------------------------------------------

export interface TaskState {
	state: string;
	/** Epoch ms of the last change of state (for FINISHED: when the last run ended). */
	at: number | null;
	lastSnapshot: string | null;
	error: string | null;
}

/** The task's `state` field, which the schema leaves untyped. Seen on file03: {state, datetime, last_snapshot}. */
export function taskState(raw: unknown): TaskState {
	const s = (raw ?? {}) as Record<string, unknown>;
	return {
		state: typeof s.state === 'string' ? s.state : 'UNKNOWN',
		at: toEpochMs(s.datetime),
		lastSnapshot: typeof s.last_snapshot === 'string' ? s.last_snapshot : null,
		error: typeof s.error === 'string' && s.error ? s.error : null
	};
}

export function taskStateTone(state: string): Tone {
	switch (state) {
		case 'FINISHED':
			return 'ok';
		case 'RUNNING':
		case 'PENDING':
			return 'info';
		case 'ERROR':
			return 'bad';
		case 'HOLD':
			return 'warn';
		default:
			return '';
	}
}
