/**
 * Creating, editing and deleting periodic snapshot tasks (user's OK 2026-12-06: create and edit; 2026-12-07: delete; running a
 * task is not offered). A task takes snapshots on a schedule and deletes them again when their lifetime is over, so an edit can change
 * which snapshots get deleted, in two different ways:
 *
 * - A task stops owning snapshots (a new naming schema, "datasets below" turned off, a dataset excluded): TrueNAS
 *   (pool.snapshottask.update_will_change_retention_for, keyed by dataset) lists them. With fixate_removal_date (the default
 *   here) they keep their removal dates and are still cleaned up. Without it they stay until deleted by hand, so turning it
 *   off needs the caller to have seen that list and said so (acceptRetentionChange).
 * - A shorter lifetime: snapshots older than the new lifetime can be removed by the task's next run, and TrueNAS's
 *   preview doesn't mention it. So shortening is refused unless the caller says it accepts that (acceptShortening).
 *
 * Only the fields that really change are sent. A task's dataset is never changed (make a new task instead). Only ordinary
 * filesystems that aren't system datasets, and plain dataset names for exclusions (below the task's dataset).
 * Checked against the live task list; a failed check is Blocked (409) or an InputError (400).
 */
import { isProtectedDataset } from '../datasets.ts';
import type { SnapshotTask } from '../live.ts';
import {
	DEFAULT_NAMING_SCHEMA,
	LIFETIME_UNITS,
	MAX_LIFETIME_VALUE,
	namingProblem,
	scheduleProblem,
	toTaskSchedule,
	type LifetimeUnit,
	type TaskSchedule
} from '../snapshots.ts';
import { InputError } from './shares.ts';
import { isDatasetName } from './snapshots.ts';
import { asObject, Blocked, bool, id } from './user-writes.ts';
import type { Actor, Writer } from './writer.ts';

export interface TaskSettings {
	recursive: boolean;
	exclude: string[];
	lifetimeValue: number;
	lifetimeUnit: LifetimeUnit;
	namingSchema: string;
	schedule: TaskSchedule;
	allowEmpty: boolean;
	enabled: boolean;
}

export interface CreateTaskInput extends TaskSettings {
	dataset: string;
}

export interface UpdateTaskInput {
	id: number;
	changes: Partial<TaskSettings>;
	/** Existing snapshots keep their removal dates (the default and the safe choice). */
	fixateRemovalDate: boolean;
	/** The caller has seen which snapshots a task would stop managing and wants them left to be deleted by hand. Only matters when fixateRemovalDate is false. */
	acceptRetentionChange: boolean;
	/** The caller accepts that a shorter lifetime can remove snapshots that exist now. */
	acceptShortening: boolean;
}

const SETTING_KEYS = ['recursive', 'exclude', 'lifetimeValue', 'lifetimeUnit', 'namingSchema', 'schedule', 'allowEmpty', 'enabled'] as const;
const MAX_EXCLUDE = 50;

function datasetOf(value: unknown): string {
	const name = typeof value === 'string' ? value.trim() : '';
	if (!isDatasetName(name) || name.includes(' ')) throw new InputError('Pick a dataset.');
	if (isProtectedDataset(name)) throw new InputError('Remora leaves system datasets alone.');
	return name;
}

function excludeList(value: unknown): string[] {
	if (!Array.isArray(value) || value.length > MAX_EXCLUDE) throw new InputError(`Exclusions must be a list of up to ${MAX_EXCLUDE} datasets.`);
	const names = value.map((v) => {
		const n = typeof v === 'string' ? v.trim() : '';
		if (!isDatasetName(n) || n.includes(' ')) throw new InputError(`"${String(v)}" is not a dataset name.`);
		return n;
	});
	if (new Set(names).size !== names.length) throw new InputError('A dataset is excluded twice.');
	return names;
}

function lifetimeValue(value: unknown): number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > MAX_LIFETIME_VALUE) throw new InputError(`How long to keep snapshots is a whole number from 1 to ${MAX_LIFETIME_VALUE}.`);
	return value;
}

function lifetimeUnit(value: unknown): LifetimeUnit {
	if (typeof value !== 'string' || !(LIFETIME_UNITS as readonly string[]).includes(value)) throw new InputError(`The unit must be one of ${LIFETIME_UNITS.join(', ').toLowerCase()}.`);
	return value as LifetimeUnit;
}

function naming(value: unknown): string {
	if (typeof value !== 'string') throw new InputError('The naming schema must be text.');
	const problem = namingProblem(value.trim());
	if (problem) throw new InputError(problem);
	return value.trim();
}

function schedule(value: unknown): TaskSchedule {
	const body = asObject(value, ['minute', 'hour', 'dom', 'month', 'dow', 'begin', 'end']);
	for (const [k, v] of Object.entries(body)) if (typeof v !== 'string') throw new InputError(`The schedule's ${k} must be text.`);
	const s = toTaskSchedule(body);
	const problem = scheduleProblem(s);
	if (problem) throw new InputError(problem);
	return s;
}

function setting<K extends keyof TaskSettings>(key: K, value: unknown): TaskSettings[K] {
	switch (key) {
		case 'recursive':
		case 'allowEmpty':
		case 'enabled':
			return bool(value, key) as TaskSettings[K];
		case 'exclude':
			return excludeList(value) as TaskSettings[K];
		case 'lifetimeValue':
			return lifetimeValue(value) as TaskSettings[K];
		case 'lifetimeUnit':
			return lifetimeUnit(value) as TaskSettings[K];
		case 'namingSchema':
			return naming(value) as TaskSettings[K];
		case 'schedule':
			return schedule(value) as TaskSettings[K];
		default:
			throw new InputError(`Not accepted here: ${String(key)}.`);
	}
}

export function parseCreateTaskInput(raw: unknown): CreateTaskInput {
	const body = asObject(raw, ['dataset', ...SETTING_KEYS]);
	if (body.schedule === undefined) throw new InputError('Say when to take snapshots.');
	const recursive = body.recursive === undefined ? false : setting('recursive', body.recursive);
	const exclude = body.exclude === undefined ? [] : setting('exclude', body.exclude);
	const dataset = datasetOf(body.dataset);
	if (exclude.length && !recursive) throw new InputError('Exclusions only apply when the datasets below are included too.');
	for (const e of exclude) if (!e.startsWith(`${dataset}/`)) throw new InputError(`${e} is not below ${dataset}.`);
	return {
		dataset,
		recursive,
		exclude,
		lifetimeValue: body.lifetimeValue === undefined ? 2 : setting('lifetimeValue', body.lifetimeValue),
		lifetimeUnit: body.lifetimeUnit === undefined ? 'WEEK' : setting('lifetimeUnit', body.lifetimeUnit),
		namingSchema: body.namingSchema === undefined ? DEFAULT_NAMING_SCHEMA : setting('namingSchema', body.namingSchema),
		schedule: setting('schedule', body.schedule),
		allowEmpty: body.allowEmpty === undefined ? true : setting('allowEmpty', body.allowEmpty),
		enabled: body.enabled === undefined ? true : setting('enabled', body.enabled)
	};
}

/** What changes for a task, read the same way for the preview and for the change. */
export function parseUpdateTaskInput(raw: unknown): UpdateTaskInput {
	const body = asObject(raw, ['id', 'fixateRemovalDate', 'acceptRetentionChange', 'acceptShortening', ...SETTING_KEYS]);
	const changes: Record<string, unknown> = {};
	for (const key of SETTING_KEYS) if (body[key] !== undefined) changes[key] = setting(key, body[key]);
	return {
		id: id(body.id, 'The task'),
		changes: changes as Partial<TaskSettings>,
		fixateRemovalDate: body.fixateRemovalDate === undefined ? true : bool(body.fixateRemovalDate, 'fixateRemovalDate'),
		acceptRetentionChange: body.acceptRetentionChange === undefined ? false : bool(body.acceptRetentionChange, 'acceptRetentionChange'),
		acceptShortening: body.acceptShortening === undefined ? false : bool(body.acceptShortening, 'acceptShortening')
	};
}

/** The task as the form settings are written. */
export function settingsOf(task: SnapshotTask): TaskSettings {
	return {
		recursive: Boolean(task.recursive),
		exclude: Array.isArray(task.exclude) ? task.exclude.map(String) : [],
		lifetimeValue: Number(task.lifetime_value),
		lifetimeUnit: String(task.lifetime_unit) as LifetimeUnit,
		namingSchema: String(task.naming_schema ?? ''),
		schedule: toTaskSchedule(task.schedule),
		allowEmpty: task.allow_empty !== false,
		enabled: Boolean(task.enabled)
	};
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const LABELS: Record<keyof TaskSettings, string> = {
	recursive: 'datasets below',
	exclude: 'exclusions',
	lifetimeValue: 'how long to keep',
	lifetimeUnit: 'how long to keep',
	namingSchema: 'naming',
	schedule: 'schedule',
	allowEmpty: 'empty snapshots',
	enabled: 'on or off'
};

const HOURS: Record<LifetimeUnit, number> = { HOUR: 1, DAY: 24, WEEK: 24 * 7, MONTH: 24 * 30, YEAR: 24 * 365 };

/** A lifetime in hours (a month is 30 days, a year 365), only to tell shorter from longer. */
export function lifetimeHours(value: number, unit: LifetimeUnit): number {
	return value * HOURS[unit];
}

/** Changes that can alter which snapshots a task owns. */
const RETENTION_KEYS: ReadonlyArray<keyof TaskSettings> = ['recursive', 'exclude', 'lifetimeValue', 'lifetimeUnit', 'namingSchema', 'schedule'];

export interface Plan<P> {
	params: P;
	target: string;
}

function dataFor(changes: Partial<TaskSettings>): Record<string, unknown> {
	const data: Record<string, unknown> = {};
	if (changes.recursive !== undefined) data.recursive = changes.recursive;
	if (changes.exclude !== undefined) data.exclude = changes.exclude;
	if (changes.lifetimeValue !== undefined) data.lifetime_value = changes.lifetimeValue;
	if (changes.lifetimeUnit !== undefined) data.lifetime_unit = changes.lifetimeUnit;
	if (changes.namingSchema !== undefined) data.naming_schema = changes.namingSchema;
	if (changes.schedule !== undefined) data.schedule = changes.schedule;
	if (changes.allowEmpty !== undefined) data.allow_empty = changes.allowEmpty;
	if (changes.enabled !== undefined) data.enabled = changes.enabled;
	return data;
}

export function planCreateTask(input: CreateTaskInput, tasks: readonly SnapshotTask[]): Plan<Record<string, unknown>> {
	const clash = tasks.find((t) => t.dataset === input.dataset && t.naming_schema === input.namingSchema);
	if (clash) throw new Blocked(`${input.dataset} already has task ${clash.id} with the naming schema ${input.namingSchema}. Pick another naming schema, or change that task.`);
	const { dataset, ...settings } = input;
	return { params: { dataset, ...dataFor(settings) }, target: `snapshot task for ${dataset}` };
}

export interface UpdatePlan extends Plan<[number, Record<string, unknown>]> {
	task: SnapshotTask;
	/** The fields as sent, without fixate_removal_date, for asking TrueNAS what would change. */
	data: Record<string, unknown>;
	changed: string[];
	/** True when the change can make the task stop owning snapshots (TrueNAS is asked which). */
	retention: boolean;
	/** True when the new lifetime is shorter than the current one. */
	shortens: boolean;
}

export function planUpdateTask(input: UpdateTaskInput, tasks: readonly SnapshotTask[]): UpdatePlan {
	const task = tasks.find((t) => Number(t.id) === input.id);
	if (!task) throw new Blocked('That snapshot task is no longer there. Reload the page.');
	const current = settingsOf(task);
	const changes: Partial<TaskSettings> = {};
	for (const key of SETTING_KEYS) {
		const wanted = input.changes[key];
		if (wanted !== undefined && !same(wanted, current[key])) (changes as Record<string, unknown>)[key] = wanted;
	}
	if (changes.lifetimeValue !== undefined || changes.lifetimeUnit !== undefined) {
		// the two travel together: TrueNAS reads them as one lifetime
		changes.lifetimeValue = input.changes.lifetimeValue ?? current.lifetimeValue;
		changes.lifetimeUnit = input.changes.lifetimeUnit ?? current.lifetimeUnit;
	}
	const keys = Object.keys(changes) as Array<keyof TaskSettings>;
	if (keys.length === 0) throw new InputError('Nothing to change.');
	const recursive = changes.recursive ?? current.recursive;
	const exclude = changes.exclude ?? current.exclude;
	if (changes.recursive === false && current.exclude.length && changes.exclude === undefined) changes.exclude = [];
	if (exclude.length && !recursive && changes.exclude !== undefined && changes.exclude.length) throw new InputError('Exclusions only apply when the datasets below are included too.');
	for (const e of changes.exclude ?? []) if (!e.startsWith(`${String(task.dataset)}/`)) throw new InputError(`${e} is not below ${String(task.dataset)}.`);
	if (changes.namingSchema !== undefined) {
		const clash = tasks.find((t) => Number(t.id) !== input.id && t.dataset === task.dataset && t.naming_schema === changes.namingSchema);
		if (clash) throw new Blocked(`${String(task.dataset)} already has task ${clash.id} with the naming schema ${changes.namingSchema}.`);
	}
	const labels = [...new Set(Object.keys(changes).map((k) => LABELS[k as keyof TaskSettings]))];
	const data = dataFor(changes);
	const retention = (Object.keys(changes) as Array<keyof TaskSettings>).some((k) => RETENTION_KEYS.includes(k));
	return {
		params: [Number(task.id), { ...data, ...(retention ? { fixate_removal_date: input.fixateRemovalDate } : {}) }],
		target: `snapshot task ${task.id} of ${String(task.dataset)} (${labels.join(', ')})`,
		task,
		data,
		changed: labels,
		retention,
		shortens: changes.lifetimeValue !== undefined && changes.lifetimeUnit !== undefined && lifetimeHours(changes.lifetimeValue, changes.lifetimeUnit) < lifetimeHours(current.lifetimeValue, current.lifetimeUnit)
	};
}

/** Whether TrueNAS's answer to "which snapshots would change?" is empty. It maps dataset → snapshot names. */
export function retentionUnchanged(preview: unknown): boolean {
	if (!preview || typeof preview !== 'object') return true;
	return Object.values(preview as Record<string, unknown>).every((v) => !Array.isArray(v) || v.length === 0);
}

/** How many snapshots, in how many datasets, and the first few names. */
export function summarizeRetention(preview: unknown, shown = 20): { snapshots: number; datasets: number; names: string[] } {
	const out = { snapshots: 0, datasets: 0, names: [] as string[] };
	if (!preview || typeof preview !== 'object') return out;
	for (const names of Object.values(preview as Record<string, unknown>)) {
		if (!Array.isArray(names) || names.length === 0) continue;
		out.datasets++;
		out.snapshots += names.length;
		for (const n of names) if (out.names.length < shown) out.names.push(String(n));
	}
	return out;
}

export function createTask(writer: Writer, actor: Actor, plan: Plan<Record<string, unknown>>) {
	return writer.run(actor, 'pool.snapshottask.create', [plan.params] as never, plan.target);
}

export function updateTask(writer: Writer, actor: Actor, plan: UpdatePlan) {
	return writer.run(actor, 'pool.snapshottask.update', plan.params as never, plan.target);
}

export interface DeleteTaskInput {
	id: number;
	/** The task's dataset, typed again by the caller. */
	confirm: string;
	/**
	 * Snapshots the task made keep their removal dates and are still removed when those pass (true, the default), or stay until someone
	 * deletes them by hand (false). Deleting a task removes no snapshot by itself either way.
	 */
	fixateRemovalDate: boolean;
}

export function parseDeleteTaskInput(raw: unknown): DeleteTaskInput {
	const body = asObject(raw, ['id', 'confirm', 'fixateRemovalDate']);
	return {
		id: id(body.id, 'The task'),
		confirm: typeof body.confirm === 'string' ? body.confirm.trim() : '',
		fixateRemovalDate: body.fixateRemovalDate === undefined ? true : bool(body.fixateRemovalDate, 'fixateRemovalDate')
	};
}

/** Deleting a task: sent as `[id, {fixate_removal_date}]` and nothing else. The caller types the task's dataset. */
export function planDeleteTask(input: DeleteTaskInput, tasks: readonly SnapshotTask[]): Plan<[number, { fixate_removal_date: boolean }]> & { task: SnapshotTask } {
	const task = tasks.find((t) => Number(t.id) === input.id);
	if (!task) throw new Blocked('That snapshot task is no longer there. Reload the page.');
	const dataset = String(task.dataset);
	if (isProtectedDataset(dataset)) throw new Blocked('Remora leaves system datasets alone.');
	if (input.confirm !== dataset) throw new Blocked(`Type the task's dataset, ${dataset}, to confirm.`);
	return { params: [Number(task.id), { fixate_removal_date: input.fixateRemovalDate }], target: `snapshot task ${task.id} of ${dataset}`, task };
}

export function deleteTask(writer: Writer, actor: Actor, plan: ReturnType<typeof planDeleteTask>) {
	return writer.run(actor, 'pool.snapshottask.delete', plan.params as never, plan.target);
}
