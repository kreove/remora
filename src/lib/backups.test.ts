import { describe, expect, it } from 'vitest';
import { backupProblems } from './backups.ts';
import type { ReplicationTask } from './replication.ts';
import type { SyncTask } from './sync-tasks.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 16);

const repl = (over: Omit<Partial<ReplicationTask>, 'state'> & { state?: Partial<ReplicationTask['state']> } = {}): ReplicationTask => {
	const { state, ...rest } = over;
	return { id: 4, name: 'offsite', enabled: true, auto: true, state: { state: 'FINISHED', at: NOW - DAY, lastSnapshot: null, error: null, ...state }, ...rest } as ReplicationTask;
};
const sync = (over: Partial<SyncTask> = {}): SyncTask => ({ kind: 'cloud', id: 2, name: 'photos', enabled: true, schedule: 'daily at 02:00', job: { state: 'SUCCESS', percent: null, description: null, startedAt: NOW - DAY, finishedAt: NOW - DAY, error: null }, ...over }) as SyncTask;

describe('backupProblems', () => {
	it('says nothing about healthy tasks', () => {
		expect(backupProblems([repl()], [sync(), sync({ kind: 'rsync', id: 3 })], NOW)).toEqual([]);
	});
	it('does not double the full stop when TrueNAS ends its error with one', () => {
		const p = backupProblems([repl({ state: { state: 'ERROR', error: 'cannot receive incremental stream: dataset is busy.' } })], [], NOW);
		expect(p[0]!.text).toContain('dataset is busy. The Replication page');
		expect(p[0]!.text).not.toContain('..');
	});
	it('reports a failed replication task in red with its error, keyed by task', () => {
		const p = backupProblems([repl({ state: { state: 'ERROR', error: 'connection refused' } })], [], NOW);
		expect(p).toHaveLength(1);
		expect(p[0]).toMatchObject({ key: 'repl:4:failed', level: 'bad', title: 'Replication task “offsite” failed', href: '/replication' });
		expect(p[0]!.text).toContain('connection refused');
	});
	it('reports a failed cloud sync or rsync run, and an automatic task with no success for over a week', () => {
		const failed = sync({ job: { state: 'FAILED', percent: null, description: null, startedAt: NOW, finishedAt: NOW, error: 'bucket gone' } });
		expect(backupProblems([], [failed, sync({ kind: 'rsync', id: 3, name: 'docs', job: { ...failed.job!, state: 'FAILED', error: null } })], NOW).map((p) => [p.key, p.level])).toEqual([['cloud:2:failed', 'bad'], ['rsync:3:failed', 'bad']]);
		const old = { state: 'SUCCESS', percent: null, description: null, startedAt: NOW - 9 * DAY, finishedAt: NOW - 9 * DAY, error: null };
		expect(backupProblems([repl({ state: { at: NOW - 9 * DAY } })], [sync({ job: old })], NOW).map((p) => [p.key, p.level])).toEqual([['repl:4:stale', 'warn'], ['cloud:2:stale', 'warn']]);
	});
	it('leaves out tasks that are switched off, and manual tasks that are merely old', () => {
		expect(backupProblems([repl({ enabled: false, state: { state: 'ERROR' } })], [sync({ enabled: false, job: { state: 'FAILED', percent: null, description: null, startedAt: NOW, finishedAt: NOW, error: null } })], NOW)).toEqual([]);
		const old = { state: 'SUCCESS', percent: null, description: null, startedAt: NOW - 30 * DAY, finishedAt: NOW - 30 * DAY, error: null };
		expect(backupProblems([repl({ auto: false, state: { at: NOW - 30 * DAY } })], [sync({ schedule: 'when run by hand', job: old })], NOW)).toEqual([]);
	});
	it('clips a very long error', () => {
		const p = backupProblems([repl({ state: { state: 'ERROR', error: 'x'.repeat(2000) } })], [], NOW);
		expect(p[0]!.text.length).toBeLessThan(450);
	});
});
