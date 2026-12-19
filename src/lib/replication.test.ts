import { describe, expect, it } from 'vitest';
import { replicationNotes, retentionText, route, triggerText, type ReplicationTask } from './replication.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 16);

function task(over: Partial<ReplicationTask> = {}): ReplicationTask {
	return {
		id: 1,
		name: 'vault to backup',
		enabled: true,
		direction: 'PUSH',
		transport: 'SSH',
		peer: { credential: 'backup-box', host: 'backup.lan', port: 22, username: 'root' },
		sourceDatasets: ['vault/media'],
		targetDataset: 'tank/media',
		recursive: true,
		exclude: [],
		auto: true,
		trigger: 'daily at 00:00',
		snapshotTasks: [],
		namingSchemas: [],
		nameRegex: null,
		retention: 'same as the source',
		retentionPolicy: 'SOURCE',
		lifetimeValue: null,
		lifetimeUnit: null,
		cron: null,
		properties: true,
		fullReplication: false,
		readonly: 'SET',
		compression: null,
		speedLimit: null,
		retries: 5,
		encrypted: false,
		allowFromScratch: false,
		holdPending: false,
		state: { state: 'FINISHED', at: NOW - DAY, lastSnapshot: null, error: null },
		run: null,
		...over
	};
}

describe('route', () => {
	it('shows the direction and the remote host', () => {
		expect(route(task())).toBe('vault/media → tank/media on backup.lan');
		expect(route(task({ direction: 'PULL' }))).toBe('vault/media on backup.lan → tank/media');
		expect(route(task({ transport: 'LOCAL' }))).toBe('vault/media → tank/media');
	});
	it('shortens a long list of sources', () => {
		expect(route(task({ sourceDatasets: ['a', 'b', 'c', 'd'], transport: 'LOCAL' }))).toBe('a, b and 2 more → tank/media');
	});
});

describe('retentionText and triggerText', () => {
	it('words the retention policies', () => {
		expect(retentionText('SOURCE', null, null)).toBe('same as the source');
		expect(retentionText('CUSTOM', 2, 'WEEK')).toBe('keeps 2 weeks');
		expect(retentionText('NONE', null, null)).toBe('keeps all on the target');
		expect(retentionText(undefined, null, null)).toBe('–');
	});
	it('words what triggers a run', () => {
		expect(triggerText(false, null, false)).toBe('when run by hand');
		expect(triggerText(true, { minute: '0', hour: '0', dom: '*', month: '*', dow: '*' }, false)).toBe('daily at 00:00');
		expect(triggerText(true, null, true)).toBe('after its snapshot tasks run');
		expect(triggerText(true, null, false)).toBe('automatic');
	});
});

describe('replicationNotes', () => {
	it('does not double the full stop when the error already ends with one', () => {
		const n = replicationNotes([task({ state: { state: 'ERROR', at: NOW, lastSnapshot: null, error: 'dataset is busy.' } })], NOW);
		expect(n[0]!.text).toMatch(/: dataset is busy\.$/);
	});
	it('flags a failed task with its error', () => {
		const n = replicationNotes([task({ state: { state: 'ERROR', at: NOW, lastSnapshot: null, error: 'connection refused' } })], NOW);
		expect(n).toHaveLength(1);
		expect(n[0]).toMatchObject({ tone: 'bad' });
		expect(n[0]!.text).toContain('connection refused');
	});
	it('flags snapshot tasks that are all off, and a run that is over a week old', () => {
		const off = replicationNotes([task({ snapshotTasks: [{ id: 3, dataset: 'vault/media', enabled: false }] })], NOW);
		expect(off.map((n) => n.tone)).toEqual(['warn']);
		const old = replicationNotes([task({ state: { state: 'FINISHED', at: NOW - 9 * DAY, lastSnapshot: null, error: null } })], NOW);
		expect(old.map((n) => n.text)).toEqual(['vault to backup last finished more than a week ago.']);
	});
	it('stays quiet about a disabled task, and for a manual task that is old', () => {
		expect(replicationNotes([task({ enabled: false, state: { state: 'ERROR', at: NOW, lastSnapshot: null, error: null } })], NOW).map((n) => n.tone)).toEqual(['bad']);
		expect(replicationNotes([task({ auto: false, state: { state: 'FINISHED', at: NOW - 30 * DAY, lastSnapshot: null, error: null } })], NOW)).toEqual([]);
	});
	it('notes the options that can remove data on the target', () => {
		const n = replicationNotes([task({ allowFromScratch: true, retention: 'keeps all on the target' })], NOW);
		expect(n.map((x) => x.tone)).toEqual(['info', 'info']);
	});
});
