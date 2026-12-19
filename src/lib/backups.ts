/**
 * What is wrong with the tasks that copy data elsewhere (replication, cloud sync, rsync), as a list the email alerts, the weekly summary and the Overview all share.
 * One entry per problem, with a key that stays the same from check to check.
 */
import type { ReplicationTask } from './replication.ts';
import type { SyncTask } from './sync-tasks.ts';

export interface BackupProblem {
	/** `repl:4`, `cloud:2`, `rsync:3`, plus `:failed` or `:stale`: what makes it "the same one" from check to check. */
	key: string;
	level: 'warn' | 'bad';
	/** One line: "Replication task “offsite” failed". */
	title: string;
	text: string;
	/** The page that shows it, without a server prefix. */
	href: string;
}

/** An automatic task with no success for this long has stopped doing its job. */
export const STALE_DAYS = 7;
const DAY = 86_400_000;

/** The error text cut to 300 characters, without a closing full stop (the sentence around it adds one; TrueNAS's messages usually end in one already). */
const clip = (s: string): string => (s.length > 300 ? `${s.slice(0, 297)}…` : s.replace(/[.\s]+$/, ''));

/** A task that failed its last run (even a task switched off since: it did not finish) is red; an enabled automatic task whose last success is over a week old is amber. */
export function backupProblems(replication: readonly ReplicationTask[], sync: readonly SyncTask[], now: number): BackupProblem[] {
	const out: BackupProblem[] = [];
	for (const t of replication) {
		if (!t.enabled) continue;
		const label = `Replication task “${t.name}”`;
		if (t.state.state === 'ERROR') {
			out.push({ key: `repl:${t.id}:failed`, level: 'bad', title: `${label} failed`, text: `${label} failed its last run${t.state.error ? `: ${clip(t.state.error)}` : ''}. The Replication page lists it.`, href: '/replication' });
		} else if (t.auto && t.state.state === 'FINISHED' && t.state.at !== null && now - t.state.at > STALE_DAYS * DAY) {
			out.push({ key: `repl:${t.id}:stale`, level: 'warn', title: `${label} has not finished a run in over a week`, text: `${label} last finished more than ${STALE_DAYS} days ago although it runs by itself. The Replication page lists it.`, href: '/replication' });
		}
	}
	for (const t of sync) {
		if (!t.enabled) continue;
		const label = `${t.kind === 'cloud' ? 'Cloud sync' : 'Rsync'} task “${t.name}”`;
		const key = `${t.kind}:${t.id}`;
		if (t.job?.state === 'FAILED') {
			out.push({ key: `${key}:failed`, level: 'bad', title: `${label} failed`, text: `${label} failed its last run${t.job.error ? `: ${clip(t.job.error)}` : ''}. The Cloud sync and rsync page lists it.`, href: '/sync-tasks' });
		} else if (t.schedule !== 'when run by hand' && t.job?.state === 'SUCCESS' && t.job.finishedAt !== null && now - t.job.finishedAt > STALE_DAYS * DAY) {
			out.push({ key: `${key}:stale`, level: 'warn', title: `${label} has not succeeded in over a week`, text: `${label} last succeeded more than ${STALE_DAYS} days ago although it has a schedule. The Cloud sync and rsync page lists it.`, href: '/sync-tasks' });
		}
	}
	return out;
}
