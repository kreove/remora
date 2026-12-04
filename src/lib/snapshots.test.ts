import { describe, expect, it } from 'vitest';
import type { SnapshotTask } from './live.ts';
import { coverage, coverageGaps, describeLifetime, describeSchedule, taskState, taskStateTone } from './snapshots.ts';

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
