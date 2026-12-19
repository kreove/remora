/**
 * Creating, editing and deleting an rsync task (user's request 2026-12-19: "Build rsync tasks"). The pure rules, shared by the dialogs and the server (`server/rsync-writes.ts`).
 *
 * **Create** makes an rsync task **over SSH** with an SSH connection that already exists in TrueNAS (Remora makes and keeps no key): a folder on this server, the other host, a path
 * there, push or pull, a schedule and the usual options. **Edit** changes only the description, the schedule and the options; the folder, the account it runs as, the method, the other
 * end, the connection and the direction are never changed (make a new task for those). **Delete** removes the task and nothing it copied, on either side.
 * Never sent: `extra` (free rsync arguments), `ssh_keyscan`, `quiet`, scripts, a module (rsync daemon) setup, `validate_rpath: false`.
 */
import { scheduleProblem, toTaskSchedule, type TaskSchedule } from './snapshots.ts';
import { isProtectedDataset } from './datasets.ts';
import { RSYNC_FLAGS, type RsyncFlag, type RsyncFlags, type SyncTask } from './sync-tasks.ts';

export type RsyncDirection = 'PUSH' | 'PULL';

/** TrueNAS's own defaults, which the form starts from. */
export const DEFAULT_FLAGS: RsyncFlags = { archive: false, recursive: true, times: true, compress: true, delete: false, preserveperm: false, preserveattr: false, delayupdates: true };

export const FLAG_LABELS: Record<RsyncFlag, { label: string; hint: string }> = {
	archive: { label: 'Archive', hint: 'recursive, and keeps symlinks, permissions, times, group and special files' },
	recursive: { label: 'Recursive', hint: 'copies the folders below too' },
	times: { label: 'Keep times', hint: 'keeps the files’ modification times' },
	compress: { label: 'Compress', hint: 'compresses what goes over the network' },
	delete: { label: 'Delete extra files', hint: 'removes files at the destination that the source does not have' },
	preserveperm: { label: 'Keep permissions', hint: 'keeps the files’ permissions' },
	preserveattr: { label: 'Keep extended attributes', hint: 'keeps extended attributes' },
	delayupdates: { label: 'Delay updates', hint: 'puts files in place only when everything has been transferred' }
};

export const MAX_DESC = 200;
export const MAX_PATH = 1023;

/** A cron schedule as rsync tasks have it: five fields, no time window. */
export const cronOnly = (s: TaskSchedule): Pick<TaskSchedule, 'minute' | 'hour' | 'dom' | 'month' | 'dow'> => ({ minute: s.minute, hour: s.hour, dom: s.dom, month: s.month, dow: s.dow });

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Why a folder on this server can't be the task's, without looking anything up (null: it can). */
export function rsyncLocalPathProblem(path: string, pools: readonly string[]): string | null {
	if (!path) return 'Give the folder on this server.';
	if (path.length > MAX_PATH) return `The folder path is at most ${MAX_PATH} characters.`;
	if (CONTROL.test(path)) return 'The folder path has characters that are not allowed.';
	if (!path.startsWith('/mnt/')) return 'The folder must be under /mnt/<pool>/…';
	const parts = path.slice('/mnt/'.length).split('/');
	if (parts.at(-1) === '') parts.pop();
	if (parts.some((p) => p === '' || p === '.' || p === '..')) return 'The folder must be a plain path (no "..", "." or empty parts).';
	if (!pools.includes(parts[0]!)) return `${parts[0]} is not one of this server's pools (${pools.join(', ') || 'none'}).`;
	if (parts.length < 2) return 'That is a whole pool: pick a dataset or a folder inside it.';
	if (isProtectedDataset(parts.join('/'))) return 'That is inside a system folder (hidden, ix-apps or ix-applications): Remora leaves those alone.';
	return null;
}

/** The path as TrueNAS should get it: no trailing slash. */
export const cleanLocalPath = (path: string): string => (path.length > 1 && path.endsWith('/') ? path.replace(/\/+$/, '') : path);

// A host name, an IPv4 address or an IPv6 address, optionally with the remote account in front (user@host). A name can never start with "-": it would be taken for an ssh option.
const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const IPV6 = /^[0-9A-Fa-f:]{2,45}$/;
const REMOTE_USER = /^[A-Za-z_][A-Za-z0-9._-]{0,31}$/;

export function rsyncHostProblem(host: string): string | null {
	if (!host.trim()) return 'Give the other host (a name or an address).';
	const at = host.lastIndexOf('@');
	const user = at >= 0 ? host.slice(0, at) : null;
	const name = at >= 0 ? host.slice(at + 1) : host;
	if (user !== null && !REMOTE_USER.test(user)) return 'The account before the @ is a plain user name.';
	if (!HOST.test(name) && !(name.includes(':') && IPV6.test(name))) return 'The host is a name or an address, like backup.lan, 10.0.0.5 or user@backup.lan.';
	return null;
}

export function rsyncRemotePathProblem(path: string): string | null {
	if (!path) return 'Give the path on the other host.';
	if (path.length > MAX_PATH) return `The remote path is at most ${MAX_PATH} characters.`;
	if (CONTROL.test(path)) return 'The remote path has characters that are not allowed.';
	if (!path.startsWith('/')) return 'The remote path starts with / (it is a full path on the other host).';
	if (path.split('/').some((p) => p === '..')) return 'The remote path may not contain "..".';
	if (path.replace(/\//g, '') === '') return 'The remote path may not be the whole file system.';
	return null;
}

export const rsyncPortProblem = (port: number): string | null => (Number.isInteger(port) && port >= 1 && port <= 65535 ? null : 'The port is a number from 1 to 65535.');

export function rsyncDescProblem(desc: string): string | null {
	if (desc.length > MAX_DESC) return `The description is at most ${MAX_DESC} characters.`;
	if (CONTROL.test(desc)) return 'The description has characters that are not allowed.';
	return null;
}

// --- create ---------------------------------------------------------------------------------------------------------

export interface RsyncCreateInput {
	/** The folder on this server, /mnt/<pool>/… */
	path: string;
	/** The account the task runs as on this server. */
	user: string;
	/** The other host, optionally `account@host`. */
	remoteHost: string;
	remotePort: number;
	/** The id of an SSH connection that exists in TrueNAS. */
	connectionId: number;
	/** The full path on the other host. */
	remotePath: string;
	direction: RsyncDirection;
	desc: string;
	schedule: TaskSchedule;
	flags: RsyncFlags;
	enabled: boolean;
	/** The person ticked that this task deletes files. */
	acceptDeletes: boolean;
}

/** What the server read to decide (null: it could not be read, which stops the change). */
export interface RsyncCreateFacts {
	pools: string[];
	/** What the folder is: whether it exists, is a folder, and the dataset it is in. */
	path: { exists: boolean; isDirectory: boolean; dataset: string | null } | null;
	/** Whether the dataset the folder is in is locked (null: not known). */
	datasetLocked: boolean | null;
	/** The accounts a task may run as: not root and not a system account. */
	users: string[] | null;
	connections: Array<{ id: number; name: string }> | null;
}

/** Why the task can't be made (null: it can). The static rules come first so a form can use them without the facts. */
export function rsyncCreateStaticProblem(i: RsyncCreateInput, pools: readonly string[]): string | null {
	return (
		rsyncLocalPathProblem(i.path, pools) ??
		(i.user.trim() ? null : 'Pick the account the task runs as.') ??
		rsyncHostProblem(i.remoteHost) ??
		rsyncPortProblem(i.remotePort) ??
		rsyncRemotePathProblem(i.remotePath) ??
		(Number.isSafeInteger(i.connectionId) && i.connectionId > 0 ? null : 'Pick an SSH connection.') ??
		rsyncDescProblem(i.desc) ??
		scheduleProblem(i.schedule) ??
		(i.flags.delete && !i.acceptDeletes ? 'This task deletes files at the destination. Tick the box to say you know.' : null)
	);
}

export function rsyncCreateProblem(i: RsyncCreateInput, f: RsyncCreateFacts): string | null {
	const s = rsyncCreateStaticProblem(i, f.pools);
	if (s) return s;
	if (f.path === null) return 'Remora could not look at that folder on the server.';
	if (!f.path.exists) return 'That folder does not exist on this server.';
	if (!f.path.isDirectory) return 'That is a file, not a folder.';
	if (f.path.dataset === null) return 'That folder is not inside a dataset Remora can see.';
	if (f.datasetLocked === null) return 'Remora could not tell whether that dataset is locked.';
	if (f.datasetLocked) return 'That dataset is locked. Unlock it first.';
	if (f.users === null) return 'The accounts could not be read, so Remora cannot check the user.';
	if (!f.users.includes(i.user)) return `${i.user} is not an account an rsync task may run as here (not root, and not a system account).`;
	if (f.connections === null) return 'The SSH connections could not be read.';
	if (!f.connections.some((c) => c.id === i.connectionId)) return 'That SSH connection does not exist (any more). Reload the page.';
	return null;
}

/** The parameters of `rsynctask.create`: exactly these, nothing else. */
export function createParams(i: RsyncCreateInput) {
	return {
		path: cleanLocalPath(i.path),
		user: i.user,
		mode: 'SSH' as const,
		remotehost: i.remoteHost.trim(),
		remoteport: i.remotePort,
		ssh_credentials: i.connectionId,
		remotepath: i.remotePath,
		direction: i.direction,
		desc: i.desc.trim(),
		schedule: cronOnly(i.schedule),
		recursive: i.flags.recursive,
		times: i.flags.times,
		compress: i.flags.compress,
		archive: i.flags.archive,
		delete: i.flags.delete,
		preserveperm: i.flags.preserveperm,
		preserveattr: i.flags.preserveattr,
		delayupdates: i.flags.delayupdates,
		enabled: i.enabled,
		validate_rpath: true
	};
}

export const createTarget = (i: RsyncCreateInput): string => `create rsync task ${i.desc.trim() || cleanLocalPath(i.path)} (${i.direction === 'PUSH' ? `${cleanLocalPath(i.path)} to ${i.remoteHost.trim()}:${i.remotePath}` : `${i.remoteHost.trim()}:${i.remotePath} to ${cleanLocalPath(i.path)}`}, as ${i.user}${i.flags.delete ? ', deletes extra files' : ''})`;

// --- edit -----------------------------------------------------------------------------------------------------------

export interface RsyncEditInput {
	id: number;
	desc?: string;
	schedule?: TaskSchedule;
	flags?: Partial<RsyncFlags>;
	acceptDeletes?: boolean;
}

export const sameCron = (a: TaskSchedule | null, b: TaskSchedule | null): boolean => (!a || !b ? a === b : a.minute === b.minute && a.hour === b.hour && a.dom === b.dom && a.month === b.month && a.dow === b.dow);

/** The task's cron fields as the form edits them (null for a task with no schedule). */
export const cronOf = (t: Pick<SyncTask, 'rsync'>): TaskSchedule | null => (t.rsync?.cron ? toTaskSchedule(t.rsync.cron) : null);

/** The names of the fields that really differ from the task as it is now. */
export function rsyncChangedFields(i: RsyncEditInput, t: SyncTask): string[] {
	const out: string[] = [];
	if (!t.rsync) return out;
	if (i.desc !== undefined && i.desc.trim() !== t.rsync.desc) out.push('description');
	if (i.schedule !== undefined && !sameCron(i.schedule, cronOf(t))) out.push('schedule');
	for (const f of RSYNC_FLAGS) if (i.flags?.[f] !== undefined && i.flags[f] !== t.rsync.flags[f]) out.push(f);
	return out;
}

/** Why the edit can't be made (null: it can). */
export function rsyncEditProblem(i: RsyncEditInput, t: SyncTask): string | null {
	if (t.kind !== 'rsync' || !t.rsync) return 'That is not an rsync task.';
	if (i.desc !== undefined) {
		const p = rsyncDescProblem(i.desc);
		if (p) return p;
	}
	if (i.schedule !== undefined) {
		const p = scheduleProblem(i.schedule);
		if (p) return p;
	}
	const changed = rsyncChangedFields(i, t);
	if (!changed.length) return 'Nothing to change.';
	if (i.flags?.delete === true && !t.rsync.flags.delete && !i.acceptDeletes) return 'Switching “Delete extra files” on makes the task remove files at the destination. Tick the box to say you know.';
	return null;
}

/** The parameters of `rsynctask.update`: only what differs. */
export function updateParams(i: RsyncEditInput, t: SyncTask): Record<string, unknown> {
	const p: Record<string, unknown> = {};
	if (!t.rsync) return p;
	if (i.desc !== undefined && i.desc.trim() !== t.rsync.desc) p.desc = i.desc.trim();
	if (i.schedule !== undefined && !sameCron(i.schedule, cronOf(t))) p.schedule = cronOnly(i.schedule);
	for (const f of RSYNC_FLAGS) if (i.flags?.[f] !== undefined && i.flags[f] !== t.rsync.flags[f]) p[f] = i.flags[f];
	return p;
}

// --- delete ---------------------------------------------------------------------------------------------------------

/** The task's name typed again; running tasks are refused. */
export function rsyncDeleteProblem(t: SyncTask, confirm: string): string | null {
	if (t.kind !== 'rsync') return 'That is not an rsync task.';
	if (t.job?.state === 'RUNNING' || t.job?.state === 'WAITING') return 'It is running: wait until it has finished, then delete it.';
	if (confirm.trim() !== t.name) return `Type the task's name, ${t.name}, to confirm.`;
	return null;
}
