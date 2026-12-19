import { describe, expect, it } from 'vitest';
import { cloudMode, jobTone, scheduleText, syncNotes, type SyncTask } from './sync-tasks.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 16);

function task(over: Partial<SyncTask> = {}): SyncTask {
	return {
		kind: 'cloud',
		id: 1,
		name: 'photos to B2',
		enabled: true,
		path: '/mnt/vault/photos',
		direction: 'PUSH',
		remote: 'bucket/photos on Backblaze B2 (offsite)',
		schedule: 'daily at 02:00',
		mode: 'copy (never deletes)',
		options: [],
		locked: false,
		job: { state: 'SUCCESS', percent: null, description: null, startedAt: NOW - DAY - 600_000, finishedAt: NOW - DAY, error: null },
		removesFiles: false,
		rsync: null,
		...over
	};
}

describe('words', () => {
	it('says what a cloud mode does to the destination', () => {
		expect(cloudMode('COPY')).toContain('never deletes');
		expect(cloudMode('SYNC')).toContain('match');
		expect(cloudMode('MOVE')).toContain('deletes the source');
		expect(cloudMode(undefined)).toBe('–');
	});
	it('words a schedule, or says it only runs by hand', () => {
		expect(scheduleText({ minute: '0', hour: '2', dom: '*', month: '*', dow: '*' })).toBe('daily at 02:00');
		expect(scheduleText(null)).toBe('when run by hand');
	});
	it('gives a state a tone', () => {
		expect(jobTone('SUCCESS')).toBe('ok');
		expect(jobTone('FAILED')).toBe('bad');
		expect(jobTone('RUNNING')).toBe('info');
		expect(jobTone('ABORTED')).toBe('warn');
		expect(jobTone('x')).toBe('');
	});
});

describe('syncNotes', () => {
	it('flags a failed last run with its error, even when the task is off', () => {
		const n = syncNotes([task({ enabled: false, job: { state: 'FAILED', percent: null, description: null, startedAt: NOW, finishedAt: NOW, error: 'bucket gone' } })], NOW);
		expect(n).toHaveLength(1);
		expect(n[0]).toMatchObject({ tone: 'bad' });
		expect(n[0]!.text).toContain('bucket gone');
	});
	it('flags a locked dataset, and a success over a week old only when it runs by itself', () => {
		expect(syncNotes([task({ locked: true })], NOW).map((n) => n.tone)).toEqual(['warn']);
		const old = { state: 'SUCCESS', percent: null, description: null, startedAt: NOW - 9 * DAY, finishedAt: NOW - 9 * DAY, error: null };
		expect(syncNotes([task({ job: old })], NOW).map((n) => n.text)).toEqual(['Cloud sync task “photos to B2” last succeeded more than a week ago.']);
		expect(syncNotes([task({ job: old, schedule: 'when run by hand' })], NOW)).toEqual([]);
	});
	it('notes a task that deletes at the destination, and stays quiet about a healthy one', () => {
		expect(syncNotes([task({ removesFiles: true, kind: 'rsync', name: 'docs' })], NOW).map((n) => n.text)).toEqual(['Rsync task “docs” deletes files at the destination that are no longer at the source.']);
		expect(syncNotes([task()], NOW)).toEqual([]);
	});
});
