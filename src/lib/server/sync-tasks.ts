/**
 * Turns TrueNAS's cloud sync and rsync tasks into what the page shows (`lib/sync-tasks.ts`). Read defensively: a missing field is a missing value.
 * The queries never ask for a cloud login (`credentials.provider`), the encryption password or salt, the pre and post scripts, the extra arguments or an SSH key, and nothing here reads them.
 */
import { toEpochMs } from '../format.ts';
import { toTaskSchedule } from '../snapshots.ts';
import { cloudMode, RSYNC_FLAGS, scheduleText, syncNotes, type RsyncFlags, type SyncJob, type SyncTask, type SyncTasksResponse } from '../sync-tasks.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const PROVIDERS: Record<string, string> = {
	AZUREBLOB: 'Azure Blob Storage',
	B2: 'Backblaze B2',
	BOX: 'Box',
	DROPBOX: 'Dropbox',
	FTP: 'FTP',
	GOOGLE_CLOUD_STORAGE: 'Google Cloud Storage',
	GOOGLE_DRIVE: 'Google Drive',
	GOOGLE_PHOTOS: 'Google Photos',
	HTTP: 'HTTP',
	HUBIC: 'hubiC',
	MEGA: 'Mega',
	ONEDRIVE: 'OneDrive',
	OPENSTACK_SWIFT: 'OpenStack Swift',
	PCLOUD: 'pCloud',
	S3: 'S3',
	SFTP: 'SFTP',
	STORJ_IX: 'Storj',
	WEBDAV: 'WebDAV',
	YANDEX: 'Yandex'
};

export function toJob(raw: unknown): SyncJob | null {
	const j = obj(raw);
	if (!Object.keys(j).length) return null;
	const progress = obj(j.progress);
	return {
		state: text(j.state) ?? 'UNKNOWN',
		percent: num(progress.percent),
		description: text(progress.description),
		startedAt: toEpochMs(j.time_started),
		finishedAt: toEpochMs(j.time_finished),
		error: text(j.error)
	};
}

export function toCloudTask(raw: unknown): SyncTask | null {
	const r = obj(raw);
	const id = num(r.id);
	if (id === null) return null;
	const path = text(r.path) ?? '';
	const cred = obj(r.credentials);
	const provider = text(obj(cred.provider).type);
	const attrs = obj(r.attributes);
	const where = [text(attrs.bucket), text(attrs.folder)].filter(Boolean).join('/');
	const account = [provider ? (PROVIDERS[provider] ?? provider) : null, text(cred.name) ? `(${text(cred.name)})` : null].filter(Boolean).join(' ');
	const mode = r.transfer_mode;
	const options = [
		r.snapshot === true ? 'takes a snapshot first' : '',
		r.follow_symlinks === true ? 'follows symlinks' : '',
		r.filename_encryption === true ? 'encrypts file names' : '',
		r.create_empty_src_dirs === true ? 'creates empty folders' : '',
		num(r.transfers) ? `${num(r.transfers)} transfers at once` : '',
		arr(r.include).length ? `includes ${arr(r.include).length} pattern${arr(r.include).length === 1 ? '' : 's'}` : '',
		arr(r.exclude).length ? `excludes ${arr(r.exclude).length} pattern${arr(r.exclude).length === 1 ? '' : 's'}` : '',
		arr(r.bwlimit).length ? 'has a bandwidth limit' : ''
	].filter(Boolean);
	return {
		kind: 'cloud',
		id,
		name: text(r.description) ?? (path || `task ${id}`),
		enabled: r.enabled !== false,
		path,
		direction: r.direction === 'PULL' ? 'PULL' : 'PUSH',
		remote: [where || null, account ? `on ${account}` : null].filter(Boolean).join(' ') || '–',
		schedule: scheduleText(r.schedule),
		mode: cloudMode(mode),
		options,
		locked: r.locked === true,
		job: toJob(r.job),
		removesFiles: mode === 'SYNC' || mode === 'MOVE',
		rsync: null
	};
}

export function toRsyncTask(raw: unknown): SyncTask | null {
	const r = obj(raw);
	const id = num(r.id);
	if (id === null) return null;
	const path = text(r.path) ?? '';
	const ssh = text(obj(r.ssh_credentials).name);
	const user = text(r.user);
	const host = text(r.remotehost);
	const remote =
		r.mode === 'MODULE'
			? `module ${text(r.remotemodule) ?? '–'}${host ? ` on ${host}` : ''}`
			: `${user && host ? `${user}@` : ''}${host ?? '–'}${num(r.remoteport) && num(r.remoteport) !== 22 ? `:${num(r.remoteport)}` : ''}:${text(r.remotepath) ?? ''}${ssh ? ` (connection “${ssh}”)` : ''}`;
	const modes = [r.archive === true ? 'archive' : '', r.recursive === true ? 'recursive' : '', r.delete === true ? 'deletes extra files at the destination' : '', r.compress === true ? 'compressed' : '', r.times === true ? 'keeps times' : '', r.preserveperm === true ? 'keeps permissions' : '', r.preserveattr === true ? 'keeps attributes' : '', r.delayupdates === true ? 'delays updates' : ''].filter(Boolean);
	return {
		kind: 'rsync',
		id,
		name: text(r.desc) ?? (path || `task ${id}`),
		enabled: r.enabled !== false,
		path,
		direction: r.direction === 'PULL' ? 'PULL' : 'PUSH',
		remote,
		schedule: scheduleText(r.schedule),
		mode: `${r.mode === 'MODULE' ? 'rsync module' : 'over SSH'}${user ? `, as ${user}` : ''}`,
		options: modes,
		locked: r.locked === true,
		job: toJob(r.job),
		removesFiles: r.delete === true,
		rsync: {
			desc: text(r.desc) ?? '',
			user,
			mode: r.mode === 'MODULE' ? 'MODULE' : 'SSH',
			flags: Object.fromEntries(RSYNC_FLAGS.map((f) => [f, r[f] === true])) as RsyncFlags,
			cron: r.schedule && typeof r.schedule === 'object' ? toTaskSchedule(r.schedule) : null
		}
	};
}

export function toSyncTasks(facts: { cloud: unknown; rsync: unknown; problems: string[]; now: number }): SyncTasksResponse {
	const list = (raw: unknown, shape: (r: unknown) => SyncTask | null): SyncTask[] | null => (raw === null ? null : arr(raw).flatMap((r) => { const t = shape(r); return t ? [t] : []; }));
	const cloud = list(facts.cloud, toCloudTask);
	const rsync = list(facts.rsync, toRsyncTask);
	return { cloud, rsync, notes: syncNotes([...(cloud ?? []), ...(rsync ?? [])], facts.now), problems: facts.problems, readAt: facts.now };
}
