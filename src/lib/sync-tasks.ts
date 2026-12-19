/**
 * The Cloud sync and Rsync page (read-only first draft): the tasks that copy a folder to or from a cloud storage account or another host, when each runs, how its last run ended,
 * and what deserves a look. Types and pure rules shared by the server's shaping and the page. **Nothing secret is here**: no cloud login, no encryption password or salt,
 * no pre or post script, no rsync arguments, no SSH key.
 */
import { describeSchedule, type TaskSchedule } from './snapshots.ts';

/** The rsync options that can be on or off, as TrueNAS names them. */
export const RSYNC_FLAGS = ['archive', 'recursive', 'times', 'compress', 'delete', 'preserveperm', 'preserveattr', 'delayupdates'] as const;
export type RsyncFlag = (typeof RSYNC_FLAGS)[number];
export type RsyncFlags = Record<RsyncFlag, boolean>;

/** What editing an rsync task needs and the list does not show: the description as stored, the account it runs as, the method, the options and the schedule's cron fields. */
export interface RsyncDetail {
	desc: string;
	user: string | null;
	mode: 'SSH' | 'MODULE';
	flags: RsyncFlags;
	cron: TaskSchedule | null;
}

export interface SyncJob {
	/** SUCCESS, FAILED, ABORTED, RUNNING, WAITING… as TrueNAS names it. */
	state: string;
	/** 0-100 while it runs, or null. */
	percent: number | null;
	description: string | null;
	startedAt: number | null;
	finishedAt: number | null;
	error: string | null;
}

export interface SyncTask {
	kind: 'cloud' | 'rsync';
	id: number;
	/** Cloud sync: the description. Rsync: the description, or the path when it has none. */
	name: string;
	enabled: boolean;
	/** The dataset folder on this server. */
	path: string;
	direction: 'PUSH' | 'PULL';
	/** The other end in words: "bucket/folder on Backblaze B2 (offsite)", "backup@host:/path", "module on host". */
	remote: string;
	/** In words: "daily at 00:00". */
	schedule: string;
	/** What it does to the destination: cloud "sync", "copy" or "move"; rsync a short list ("archive", "delete extra files"…). */
	mode: string;
	/** Options worth listing, in words. */
	options: string[];
	locked: boolean;
	job: SyncJob | null;
	/** Does this task remove files at the destination that the source no longer has? */
	removesFiles: boolean;
	/** Rsync tasks only: what the edit dialog starts from. Null for a cloud sync task. */
	rsync: RsyncDetail | null;
}

export interface SyncTasksResponse {
	cloud: SyncTask[] | null;
	rsync: SyncTask[] | null;
	notes: SyncNote[];
	problems: string[];
	readAt: number;
}

export interface SyncNote {
	tone: 'bad' | 'warn' | 'info';
	text: string;
}

const DAY = 86_400_000;

export const jobTone = (state: string): 'ok' | 'bad' | 'info' | 'warn' | '' => {
	switch (state) {
		case 'SUCCESS':
			return 'ok';
		case 'FAILED':
			return 'bad';
		case 'RUNNING':
		case 'WAITING':
			return 'info';
		case 'ABORTED':
			return 'warn';
		default:
			return '';
	}
};

export const cloudMode = (mode: unknown): string => (mode === 'SYNC' ? 'sync (makes the destination match)' : mode === 'MOVE' ? 'move (deletes the source files once copied)' : mode === 'COPY' ? 'copy (never deletes)' : '–');

export const scheduleText = (schedule: unknown): string => (schedule && typeof schedule === 'object' ? describeSchedule(schedule) : 'when run by hand');

/** What deserves a look: a failed last run, a task on a locked dataset, one that has not succeeded for a long time, and tasks that delete files. */
export function syncNotes(tasks: readonly SyncTask[], now: number): SyncNote[] {
	const notes: SyncNote[] = [];
	for (const t of tasks) {
		const label = `${t.kind === 'cloud' ? 'Cloud sync' : 'Rsync'} task “${t.name}”`;
		if (t.job?.state === 'FAILED') notes.push({ tone: 'bad', text: `${label} failed${t.job.error ? `: ${t.job.error.replace(/[.\s]+$/, '')}` : ''}.` });
		if (!t.enabled) continue;
		if (t.locked) notes.push({ tone: 'warn', text: `${label} is on a locked dataset, so it cannot run.` });
		else if (t.job?.state === 'SUCCESS' && t.job.finishedAt !== null && t.schedule !== 'when run by hand' && now - t.job.finishedAt > 7 * DAY) notes.push({ tone: 'warn', text: `${label} last succeeded more than a week ago.` });
		if (t.removesFiles) notes.push({ tone: 'info', text: `${label} deletes files at the destination that are no longer at the source.` });
	}
	return notes;
}
