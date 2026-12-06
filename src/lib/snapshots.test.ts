import { describe, expect, it } from 'vitest';
import type { SnapshotTask } from './live.ts';
import {
	choiceFromSchedule,
	coverage,
	coverageGaps,
	cronFieldProblem,
	DEFAULT_NAMING_SCHEMA,
	describeLifetime,
	describeSchedule,
	namingProblem,
	scheduleFromChoice,
	scheduleProblem,
	taskState,
	taskStateTone,
	toTaskSchedule,
	type ScheduleChoice,
	type TaskSchedule
} from './snapshots.ts';

/** file03's one task, as pool.snapshottask.query returned it on 2026-12-04. */
const vault = {
	id: 11,
	dataset: 'vault',
	recursive: true,
	exclude: ['vault/media'],
	lifetime_value: 2,
	lifetime_unit: 'DAY',
	naming_schema: 'auto-%Y-%m-%d_%H-%M',
	allow_empty: true,
	enabled: true,
	schedule: { minute: '0', hour: '0', dom: '*', month: '*', dow: '*', begin: '00:00', end: '23:59' },
	state: { state: 'FINISHED', datetime: { $date: 1796338800000 }, last_snapshot: 'vault@auto-2026-12-04_00-00' }
} as SnapshotTask;

describe('coverage', () => {
	it('covers the dataset and its children, except excluded ones and theirs', () => {
		expect(coverage('vault', [vault]).kind).toBe('covered');
		expect(coverage('vault/backups', [vault]).kind).toBe('covered');
		expect(coverage('vault/media', [vault]).kind).toBe('excluded');
		expect(coverage('vault/media/movies', [vault]).kind).toBe('excluded');
		// A sibling whose name only starts the same is not below vault/media.
		expect(coverage('vault/media-old', [vault]).kind).toBe('covered');
		expect(coverage('vaultx', [vault]).kind).toBe('none');
		expect(coverage('minivault', [vault]).kind).toBe('none');
	});

	it('does not reach children without recursive, and prefers an enabled task', () => {
		const flat = { ...vault, id: 12, recursive: false, exclude: [] } as SnapshotTask;
		expect(coverage('vault/backups', [flat]).kind).toBe('none');
		const off = { ...vault, id: 13, enabled: false } as SnapshotTask;
		expect(coverage('vault/backups', [off]).kind).toBe('disabled');
		expect(coverage('vault/backups', [off, vault])).toEqual({ kind: 'covered', task: vault });
		// A task directly on an excluded dataset covers it.
		const media = { ...vault, id: 14, dataset: 'vault/media', exclude: [] } as SnapshotTask;
		expect(coverage('vault/media/movies', [vault, media])).toEqual({ kind: 'covered', task: media });
	});

	it('folds gaps into their topmost dataset', () => {
		const names = ['minivault', 'minivault/backups', 'minivault/backups/veeam', 'vault', 'vault/media', 'vault/media/movies', 'vault/media/shows', 'vault/apps'];
		expect(coverageGaps(names, [vault]).map((g) => [g.dataset, g.below, g.coverage.kind])).toEqual([
			['minivault', 2, 'none'],
			['vault/media', 2, 'excluded']
		]);
		expect(coverageGaps(['vault', 'vault/apps'], [vault])).toEqual([]);
	});
});

describe('schedule and retention in words', () => {
	it('describes common schedules', () => {
		expect(describeSchedule(vault.schedule)).toBe('daily at 00:00');
		expect(describeSchedule({ minute: '15', hour: '*', dom: '*', month: '*', dow: '*', begin: '08:00', end: '18:00' })).toBe('hourly at :15, 08:00–18:00');
		expect(describeSchedule({ minute: '0', hour: '*/6', dom: '*', month: '*', dow: '*' })).toBe('every 6 hours at :00');
		expect(describeSchedule({ minute: '30', hour: '3', dom: '*', month: '*', dow: '0' })).toBe('weekly on Sun at 03:30');
		expect(describeSchedule({ minute: '0', hour: '1', dom: '*', month: '*', dow: 'mon,thu' })).toBe('weekly on Mon, Thu at 01:00');
		expect(describeSchedule({ minute: '0', hour: '2', dom: '1', month: '*', dow: '*' })).toBe('monthly on day 1 at 02:00');
		expect(describeSchedule({ minute: '0', hour: '2', dom: '1', month: '1,7', dow: '*' })).toBe('cron 0 2 1 1,7 *');
	});

	it('describes lifetimes', () => {
		expect(describeLifetime(2, 'DAY')).toBe('2 days');
		expect(describeLifetime(1, 'WEEK')).toBe('1 week');
		expect(describeLifetime(null, 'DAY')).toBe('–');
	});
});

describe('task state', () => {
	it('reads the state file03 returns', () => {
		expect(taskState(vault.state)).toEqual({ state: 'FINISHED', at: 1796338800000, lastSnapshot: 'vault@auto-2026-12-04_00-00', error: null });
		expect(taskStateTone('FINISHED')).toBe('ok');
	});
	it('copes with errors and missing state', () => {
		expect(taskState({ state: 'ERROR', datetime: { $date: 1 }, error: 'out of space' })).toMatchObject({ state: 'ERROR', error: 'out of space' });
		expect(taskState(null)).toEqual({ state: 'UNKNOWN', at: null, lastSnapshot: null, error: null });
		expect(taskStateTone('ERROR')).toBe('bad');
	});
});

describe('relative times', async () => {
	const { formatRelative } = await import('./format.ts');
	it('uses hours up to two days', () => {
		const now = 1796389200000;
		expect(formatRelative(now - 38 * 3600_000, now)).toBe('38 h ago');
		expect(formatRelative(now - 3 * 86400_000, now)).toBe('3 d ago');
	});
});

describe('naming schema', () => {
	it('needs the five date and time tokens and plain characters', () => {
		expect(namingProblem(DEFAULT_NAMING_SCHEMA)).toBeNull();
		expect(namingProblem('weekly-%Y%m%d-%H%M')).toBeNull();
		expect(namingProblem('auto-%Y-%m-%d')).toMatch(/%H, %M/);
		expect(namingProblem('')).toMatch(/uses letters/);
		expect(namingProblem('auto/%Y-%m-%d_%H-%M')).toMatch(/uses letters/);
		expect(namingProblem('a b %Y-%m-%d_%H-%M')).toMatch(/uses letters/);
		expect(namingProblem('x'.repeat(101))).toMatch(/uses letters/);
	});
});

describe('cron fields', () => {
	it('accepts the forms TrueNAS does', () => {
		for (const [v, min, max] of [['*', 0, 59], ['5', 0, 59], ['0,15,30,45', 0, 59], ['1-5', 1, 7], ['*/10', 0, 59], ['0-30/5', 0, 59], ['*/2', 0, 23]] as const) expect(cronFieldProblem('x', v, min, max)).toBeNull();
	});
	it('refuses what is outside the range or malformed', () => {
		expect(cronFieldProblem('minute', '60', 0, 59)).toMatch(/outside/);
		expect(cronFieldProblem('hour', '24', 0, 23)).toMatch(/outside/);
		expect(cronFieldProblem('day of the month', '0', 1, 31)).toMatch(/outside/);
		expect(cronFieldProblem('x', '5-1', 0, 59)).toMatch(/backwards/);
		for (const bad of ['', 'a', '1,,2', '1-2-3', '*/0', '*/x', '1/2/3', '-5', '5-', 'mon']) expect(cronFieldProblem('x', bad, 0, 59)).not.toBeNull();
	});
});

describe('schedule', () => {
	const daily = { minute: '0', hour: '2', dom: '*', month: '*', dow: '*', begin: '00:00', end: '23:59' };
	it('is checked field by field, and its window', () => {
		expect(scheduleProblem(daily)).toBeNull();
		expect(scheduleProblem({ ...daily, minute: '75' })).toMatch(/minute/);
		expect(scheduleProblem({ ...daily, dow: '8' })).toMatch(/day of the week/);
		expect(scheduleProblem({ ...daily, month: '13' })).toMatch(/month/);
		expect(scheduleProblem({ ...daily, begin: '8:00' })).toMatch(/window/);
		expect(scheduleProblem({ ...daily, begin: '20:00', end: '08:00' })).toMatch(/ends before/);
	});
	it('fills in and normalises what TrueNAS returns (day names to numbers, Sunday 0 to 7)', () => {
		expect(toTaskSchedule({ minute: '0', hour: '0', dom: '*', month: '*', dow: 'mon,Fri,sun', begin: '00:00', end: '23:59' }).dow).toBe('1,5,7');
		expect(toTaskSchedule({ dow: '0,6' }).dow).toBe('7,6');
		expect(toTaskSchedule(null)).toEqual({ minute: '0', hour: '*', dom: '*', month: '*', dow: '*', begin: '00:00', end: '23:59' });
		expect(toTaskSchedule({ minute: 15 }).minute).toBe('15');
	});
});

describe('schedule choices', () => {
	const choice = (preset: ScheduleChoice['preset'], extra: Partial<ScheduleChoice> = {}): ScheduleChoice => ({
		preset, minute: 30, hour: 3, days: [1, 3, 5], dom: 15, custom: { minute: '*/5', hour: '8-18', dom: '*', month: '*', dow: '1-5', begin: '00:00', end: '23:59' }, ...extra
	});
	it('turns each preset into a schedule', () => {
		expect(scheduleFromChoice(choice('hourly'))).toMatchObject({ minute: '30', hour: '*', dom: '*', dow: '*' });
		expect(scheduleFromChoice(choice('daily'))).toMatchObject({ minute: '30', hour: '3', dom: '*', dow: '*' });
		expect(scheduleFromChoice(choice('weekly'))).toMatchObject({ minute: '30', hour: '3', dow: '1,3,5' });
		expect(scheduleFromChoice(choice('weekly', { days: [] }))).toMatchObject({ dow: '*' });
		expect(scheduleFromChoice(choice('weekly', { days: [1, 2, 3, 4, 5, 6, 7] }))).toMatchObject({ dow: '*' });
		expect(scheduleFromChoice(choice('monthly'))).toMatchObject({ minute: '30', hour: '3', dom: '15', dow: '*' });
		expect(scheduleFromChoice(choice('custom'))).toEqual(choice('custom').custom);
		for (const p of ['hourly', 'daily', 'weekly', 'monthly', 'custom'] as const) expect(scheduleProblem(scheduleFromChoice(choice(p)))).toBeNull();
	});
	it('recognises a preset in an existing schedule, and keeps anything else as custom', () => {
		const t = (s: Partial<TaskSchedule>) => choiceFromSchedule({ minute: '0', hour: '0', dom: '*', month: '*', dow: '*', begin: '00:00', end: '23:59', ...s });
		expect(t({ hour: '*', minute: '15' })).toMatchObject({ preset: 'hourly', minute: 15 });
		expect(t({ hour: '2', minute: '30' })).toMatchObject({ preset: 'daily', hour: 2, minute: 30 });
		expect(t({ dow: 'mon,wed', hour: '4' })).toMatchObject({ preset: 'weekly', days: [1, 3], hour: 4 });
		expect(t({ dom: '1', hour: '5' })).toMatchObject({ preset: 'monthly', dom: 1, hour: 5 });
		expect(t({ hour: '*/2' }).preset).toBe('custom');
		expect(t({ minute: '*/5', hour: '*' }).preset).toBe('custom');
		expect(t({ month: '6' }).preset).toBe('custom');
		expect(t({ hour: '*', begin: '08:00', end: '18:00' }).preset).toBe('custom');
		expect(t({ dow: '1-5', hour: '1' }).preset).toBe('custom');
		expect(t({ dom: '1', dow: '1' }).preset).toBe('custom');
	});
	it('round-trips what it recognises', () => {
		const cases: Array<Partial<TaskSchedule>> = [{ hour: '*', minute: '45' }, { hour: '23', minute: '5' }, { dow: '1,5', hour: '2' }, { dom: '28', hour: '1' }];
		for (const s of cases) {
			const full = { minute: '0', hour: '0', dom: '*', month: '*', dow: '*', begin: '00:00', end: '23:59', ...s };
			expect(scheduleFromChoice(choiceFromSchedule(full))).toEqual(full);
		}
	});
});
