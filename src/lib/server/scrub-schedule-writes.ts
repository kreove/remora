/**
 * Creating and changing a pool's scrub schedule (user's OK 2026-12-07: create, edit and switch off; no delete, because switching a
 * schedule off does the same job without losing it). Key role POOL_WRITE (already there for starting and stopping a scrub), which
 * is far broader than this: the allowlist is what keeps `remora-writer` to `pool.scrub.create` and `pool.scrub.update`.
 *
 * A schedule says when TrueNAS may start a scrub and how many days must have passed since the last one (the threshold), so a
 * schedule that fires often is harmless: a scrub still only starts once the threshold is over. The pool is named by the caller and
 * looked up fresh (the schedule refers to it by id): there is at most one schedule per pool, a pool that already has one is changed
 * and not given a second, and a pool with more than one is left to TrueNAS. Only the fields that really differ are sent on an edit.
 */
import {
	DEFAULT_SCRUB_THRESHOLD,
	MAX_SCRUB_DESCRIPTION,
	scrubCronProblem,
	scrubThresholdProblem,
	toScrubCron,
	type ScrubCron
} from '../zfs.ts';
import { POOL_NAME } from './scrub-writes.ts';
import { InputError } from './shares.ts';
import { asObject, Blocked, bool } from './user-writes.ts';
import type { Actor, Writer } from './writer.ts';

export interface ScrubScheduleInput {
	pool: string;
	/** Days that must pass after a scrub before the next may start. */
	threshold?: number;
	description?: string;
	schedule?: ScrubCron;
	enabled?: boolean;
}

/** What a schedule says now, as the form fields are written. */
export interface ScrubScheduleSettings {
	threshold: number;
	description: string;
	schedule: ScrubCron;
	enabled: boolean;
}

/** A pool and the schedules TrueNAS has for it, read just before a change. */
export interface ScrubScheduleState {
	poolId: number;
	poolName: string;
	schedules: Array<ScrubScheduleSettings & { id: number }>;
}

export function parseScrubScheduleInput(raw: unknown): ScrubScheduleInput {
	const body = asObject(raw, ['pool', 'threshold', 'description', 'schedule', 'enabled']);
	const pool = typeof body.pool === 'string' ? body.pool.trim() : '';
	if (!POOL_NAME.test(pool)) throw new InputError('Pick a pool.');
	const out: ScrubScheduleInput = { pool };
	if (body.threshold !== undefined) {
		const problem = scrubThresholdProblem(body.threshold);
		if (problem) throw new InputError(`Days between scrubs: ${problem}`);
		out.threshold = body.threshold as number;
	}
	if (body.description !== undefined) {
		if (typeof body.description !== 'string' || body.description.length > MAX_SCRUB_DESCRIPTION || /[\u0000-\u001f\u007f]/.test(body.description)) {
			throw new InputError(`The description is plain text of up to ${MAX_SCRUB_DESCRIPTION} characters.`);
		}
		out.description = body.description.trim();
	}
	if (body.schedule !== undefined) {
		const fields = asObject(body.schedule, ['minute', 'hour', 'dom', 'month', 'dow']);
		for (const [k, v] of Object.entries(fields)) if (typeof v !== 'string') throw new InputError(`The schedule's ${k} must be text.`);
		const cron = toScrubCron(fields);
		const problem = scrubCronProblem(cron);
		if (problem) throw new InputError(problem);
		out.schedule = cron;
	}
	if (body.enabled !== undefined) out.enabled = bool(body.enabled, 'enabled');
	return out;
}

/** The pool and its schedules from fresh `pool.query` and `pool.scrub.query` answers; null when TrueNAS has no such pool. */
export function toScrubScheduleState(pools: unknown, scrubs: unknown, name: string): ScrubScheduleState | null {
	const pool = (Array.isArray(pools) ? pools : []).find((p) => p && typeof p === 'object' && (p as { name?: unknown }).name === name) as { id?: unknown } | undefined;
	if (!pool || typeof pool.id !== 'number' || !Number.isSafeInteger(pool.id)) return null;
	const schedules: ScrubScheduleState['schedules'] = [];
	for (const raw of Array.isArray(scrubs) ? scrubs : []) {
		if (!raw || typeof raw !== 'object') continue;
		const s = raw as { id?: unknown; pool?: unknown; pool_name?: unknown; threshold?: unknown; description?: unknown; schedule?: unknown; enabled?: unknown };
		const poolRef = typeof s.pool === 'object' && s.pool ? (s.pool as { id?: unknown; name?: unknown }) : null;
		const mine = s.pool === pool.id || s.pool_name === name || poolRef?.id === pool.id || poolRef?.name === name;
		if (!mine || typeof s.id !== 'number') continue;
		schedules.push({
			id: s.id,
			threshold: typeof s.threshold === 'number' ? s.threshold : DEFAULT_SCRUB_THRESHOLD,
			description: typeof s.description === 'string' ? s.description : '',
			schedule: toScrubCron(s.schedule),
			enabled: s.enabled !== false
		});
	}
	return { poolId: pool.id, poolName: name, schedules };
}

export type ScrubSchedulePlan =
	| { method: 'pool.scrub.create'; params: [Record<string, unknown>]; target: string; changed: string[] }
	| { method: 'pool.scrub.update'; params: [number, Record<string, unknown>]; target: string; changed: string[] };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const LABELS = { threshold: 'days between scrubs', description: 'description', schedule: 'schedule', enabled: 'on or off' } as const;

/** What to send for this input, given what TrueNAS has now. Throws Blocked or InputError when it should not be sent. */
export function planScrubSchedule(input: ScrubScheduleInput, state: ScrubScheduleState | null): ScrubSchedulePlan {
	if (!state) throw new Blocked('TrueNAS lists no such pool.');
	if (state.schedules.length > 1) throw new Blocked(`${state.poolName} has ${state.schedules.length} scrub schedules. Remora only manages a pool with one; change them in TrueNAS.`);
	const current = state.schedules[0];
	if (!current) {
		if (input.schedule === undefined) throw new InputError('Say when to scrub.');
		const data = {
			pool: state.poolId,
			threshold: input.threshold ?? DEFAULT_SCRUB_THRESHOLD,
			description: input.description ?? '',
			schedule: input.schedule,
			enabled: input.enabled ?? true
		};
		return { method: 'pool.scrub.create', params: [data], target: `scrub schedule for ${state.poolName}`, changed: Object.values(LABELS) };
	}
	const changes: Record<string, unknown> = {};
	const changed: string[] = [];
	for (const key of ['threshold', 'description', 'schedule', 'enabled'] as const) {
		const wanted = input[key];
		if (wanted !== undefined && !same(wanted, current[key])) {
			changes[key] = wanted;
			changed.push(LABELS[key]);
		}
	}
	if (changed.length === 0) throw new InputError('Nothing to change.');
	return { method: 'pool.scrub.update', params: [current.id, changes], target: `scrub schedule of ${state.poolName} (${changed.join(', ')})`, changed };
}

export function saveScrubSchedule(writer: Writer, actor: Actor, plan: ScrubSchedulePlan) {
	return writer.run(actor, plan.method, plan.params as never, plan.target);
}
