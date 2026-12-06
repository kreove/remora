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

// --- editing a task: the schedule and the checks both sides share ------------------------------

export const LIFETIME_UNITS = ['HOUR', 'DAY', 'WEEK', 'MONTH', 'YEAR'] as const;
export type LifetimeUnit = (typeof LIFETIME_UNITS)[number];
export const MAX_LIFETIME_VALUE = 999;
export const DEFAULT_NAMING_SCHEMA = 'auto-%Y-%m-%d_%H-%M';
/** TrueNAS wants every one of these in a naming schema, so snapshot names stay unique and sortable. */
export const NAMING_TOKENS = ['%Y', '%m', '%d', '%H', '%M'] as const;
const NAMING_CHARS = /^[A-Za-z0-9_.:%-]{1,100}$/;

/** Why this naming schema won't do, or null. */
export function namingProblem(schema: string): string | null {
	if (!NAMING_CHARS.test(schema)) return 'A naming schema uses letters, digits and _ . : - % only (up to 100 characters).';
	const missing = NAMING_TOKENS.filter((t) => !schema.includes(t));
	return missing.length ? `The naming schema must contain ${missing.join(', ')} (for example ${DEFAULT_NAMING_SCHEMA}).` : null;
}

/** The cron fields of a task's schedule, as TrueNAS stores them. */
export interface TaskSchedule {
	minute: string;
	hour: string;
	dom: string;
	month: string;
	dow: string;
	begin: string;
	end: string;
}

const FIELD_RANGES: Array<[keyof Omit<TaskSchedule, 'begin' | 'end'>, string, number, number]> = [
	['minute', 'minute', 0, 59],
	['hour', 'hour', 0, 23],
	['dom', 'day of the month', 1, 31],
	['month', 'month', 1, 12],
	['dow', 'day of the week', 1, 7]
];

// Why a cron field (a star, a number, a list like 1,15, a range like 1-5, a step like 0-30/5) is wrong for its range, or null.
export function cronFieldProblem(label: string, value: string, min: number, max: number): string | null {
	if (!value || !/^[0-9*,/-]+$/.test(value)) return `The ${label} must be * or numbers, like 5, 1,15, 1-5 or */10.`;
	for (const part of value.split(',')) {
		const [range, step, ...rest] = part.split('/');
		if (rest.length || range === undefined || range === '') return `"${part}" is not a valid ${label}.`;
		if (step !== undefined && (!/^\d+$/.test(step) || Number(step) < 1)) return `"${part}" has a step that is not a positive number.`;
		if (range === '*') continue;
		const bounds = range.split('-');
		if (bounds.length > 2 || bounds.some((b) => !/^\d+$/.test(b))) return `"${part}" is not a valid ${label}.`;
		const [a, b] = bounds.map(Number) as [number, number | undefined];
		for (const n of b === undefined ? [a] : [a, b]) if (n < min || n > max) return `The ${label} goes from ${min} to ${max}; ${n} is outside that.`;
		if (b !== undefined && a > b) return `"${part}" runs backwards.`;
	}
	return null;
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Why a schedule is wrong, or null. */
export function scheduleProblem(s: TaskSchedule): string | null {
	for (const [key, label, min, max] of FIELD_RANGES) {
		const p = cronFieldProblem(label, s[key], min, max);
		if (p) return p;
	}
	if (!CLOCK.test(s.begin) || !CLOCK.test(s.end)) return 'The window times are written like 08:00.';
	if (s.begin > s.end) return 'The window ends before it begins.';
	return null;
}

const DOW_NAMES: Record<string, string> = { mon: '1', tue: '2', wed: '3', thu: '4', fri: '5', sat: '6', sun: '7' };

/** A schedule as TrueNAS returned it, filled in and with day names turned into numbers (Sunday is 7). */
export function toTaskSchedule(raw: unknown): TaskSchedule {
	const s = (raw ?? {}) as Partial<Record<keyof TaskSchedule, unknown>>;
	const text = (v: unknown, fallback: string) => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : fallback);
	const dow = text(s.dow, '*')
		.toLowerCase()
		.replace(/[a-z]{3}/g, (n) => DOW_NAMES[n] ?? n)
		.replace(/\b0\b/g, '7');
	return { minute: text(s.minute, '0'), hour: text(s.hour, '*'), dom: text(s.dom, '*'), month: text(s.month, '*'), dow, begin: text(s.begin, '00:00'), end: text(s.end, '23:59') };
}

export type SchedulePreset = 'hourly' | 'daily' | 'weekly' | 'monthly' | 'custom';

/** The few things the form asks for in the simple presets; the full cron fields are for "custom". */
export interface ScheduleChoice {
	preset: SchedulePreset;
	minute: number;
	hour: number;
	/** 1 (Monday) to 7 (Sunday). */
	days: number[];
	/** Day of the month. */
	dom: number;
	custom: TaskSchedule;
}

const WHOLE_DAY = { begin: '00:00', end: '23:59' };

/** The schedule a choice stands for. */
export function scheduleFromChoice(c: ScheduleChoice): TaskSchedule {
	const base = { dom: '*', month: '*', dow: '*', ...WHOLE_DAY };
	switch (c.preset) {
		case 'hourly':
			return { ...base, minute: String(c.minute), hour: '*' };
		case 'daily':
			return { ...base, minute: String(c.minute), hour: String(c.hour) };
		case 'weekly': {
			const days = [...new Set(c.days)].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);
			return { ...base, minute: String(c.minute), hour: String(c.hour), dow: days.length && days.length < 7 ? days.join(',') : '*' };
		}
		case 'monthly':
			return { ...base, minute: String(c.minute), hour: String(c.hour), dom: String(c.dom) };
		default:
			return { ...c.custom };
	}
}

const isInt = (s: string) => /^\d+$/.test(s);

/** The choice that describes an existing schedule: a simple preset when it is one, otherwise "custom". */
export function choiceFromSchedule(raw: unknown): ScheduleChoice {
	const s = toTaskSchedule(raw);
	const custom: ScheduleChoice = { preset: 'custom', minute: Number(isInt(s.minute) ? s.minute : 0), hour: Number(isInt(s.hour) ? s.hour : 0), days: [7], dom: 1, custom: s };
	const wholeDay = s.begin === '00:00' && s.end === '23:59';
	if (!wholeDay || s.month !== '*' || !isInt(s.minute)) return custom;
	const minute = Number(s.minute);
	if (s.hour === '*' && s.dom === '*' && s.dow === '*') return { ...custom, preset: 'hourly', minute };
	if (!isInt(s.hour)) return custom;
	const hour = Number(s.hour);
	if (s.dom === '*' && s.dow === '*') return { ...custom, preset: 'daily', minute, hour };
	if (s.dom === '*' && /^[1-7](,[1-7])*$/.test(s.dow)) return { ...custom, preset: 'weekly', minute, hour, days: s.dow.split(',').map(Number) };
	if (isInt(s.dom) && s.dow === '*') return { ...custom, preset: 'monthly', minute, hour, dom: Number(s.dom) };
	return custom;
}
