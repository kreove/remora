import { describe, expect, it } from 'vitest';
import { CLOUDSYNC_FIELDS, RSYNC_FIELDS, cloudsyncQuery, rsyncQuery } from './queries.ts';
import { toCloudTask, toJob, toRsyncTask, toSyncTasks } from './sync-tasks.ts';
import { isReadMethod } from './truenas/allowlist.ts';

const NOW = Date.UTC(2026, 11, 16);

const cloud = {
	id: 2,
	description: 'photos to B2',
	path: '/mnt/vault/photos',
	direction: 'PUSH',
	transfer_mode: 'SYNC',
	enabled: true,
	schedule: { minute: '0', hour: '2', dom: '*', month: '*', dow: '*' },
	locked: false,
	snapshot: true,
	transfers: 4,
	exclude: ['*.tmp'],
	credentials: { name: 'offsite', provider: { type: 'B2', account: 'ACCOUNT-ID', key: 'SECRET-KEY' } },
	attributes: { bucket: 'my-bucket', folder: 'photos', secret: 'SECRET-ATTR' },
	encryption_password: 'SECRET-PW',
	pre_script: 'curl -u user:SECRET-SCRIPT',
	job: { id: 5, state: 'SUCCESS', time_started: { $date: NOW - 7200_000 }, time_finished: { $date: NOW - 3600_000 }, progress: { percent: 100 }, arguments: ['SECRET-ARG'] }
};

const rsync = {
	id: 3,
	desc: 'docs',
	path: '/mnt/vault/docs',
	user: 'root',
	mode: 'SSH',
	remotehost: 'backup.lan',
	remoteport: 2222,
	remotepath: '/srv/docs',
	direction: 'PUSH',
	enabled: true,
	schedule: { minute: '30', hour: '3', dom: '*', month: '*', dow: '0' },
	delete: true,
	archive: true,
	ssh_credentials: { name: 'backup-box', attributes: { private_key: 'SECRET-SSH' } },
	extra: ['--password-file=SECRET-EXTRA'],
	job: null
};

describe('shaping', () => {
	it('shapes a cloud sync task and carries no secret', () => {
		const t = toCloudTask(cloud)!;
		expect(t).toMatchObject({ kind: 'cloud', id: 2, name: 'photos to B2', path: '/mnt/vault/photos', direction: 'PUSH', remote: 'my-bucket/photos on Backblaze B2 (offsite)', schedule: 'daily at 02:00', removesFiles: true, locked: false });
		expect(t.mode).toContain('match');
		expect(t.options).toEqual(['takes a snapshot first', '4 transfers at once', 'excludes 1 pattern']);
		expect(t.job).toMatchObject({ state: 'SUCCESS', percent: 100 });
		expect(t.job!.finishedAt).toBe(NOW - 3600_000);
		const out = JSON.stringify(t);
		for (const secret of ['SECRET', 'ACCOUNT-ID']) expect(out).not.toContain(secret);
	});
	it('shapes an rsync task over SSH and carries no secret', () => {
		const t = toRsyncTask(rsync)!;
		expect(t).toMatchObject({ kind: 'rsync', id: 3, name: 'docs', remote: 'root@backup.lan:2222:/srv/docs (connection “backup-box”)', schedule: 'weekly on Sun at 03:30', removesFiles: true, job: null });
		expect(t.options).toEqual(['archive', 'deletes extra files at the destination']);
		expect(JSON.stringify(t)).not.toContain('SECRET');
	});
	it('carries what the edit dialog starts from: the description, account, method, the eight options and the cron fields (days as numbers), and nothing for a cloud task', () => {
		const t = toRsyncTask(rsync)!;
		expect(t.rsync).toEqual({
			desc: 'docs',
			user: 'root',
			mode: 'SSH',
			flags: { archive: true, recursive: false, times: false, compress: false, delete: true, preserveperm: false, preserveattr: false, delayupdates: false },
			cron: { minute: '30', hour: '3', dom: '*', month: '*', dow: '7', begin: '00:00', end: '23:59' }
		});
		expect(toRsyncTask({ ...rsync, mode: 'MODULE' })!.rsync!.mode).toBe('MODULE');
		expect(toRsyncTask({ ...rsync, schedule: null })!.rsync!.cron).toBeNull();
		expect(toCloudTask(cloud)!.rsync).toBeNull();
	});
	it('names an rsync module, and falls back to the path or id for a nameless task', () => {
		expect(toRsyncTask({ ...rsync, mode: 'MODULE', remotemodule: 'backups' })!.remote).toBe('module backups on backup.lan');
		expect(toRsyncTask({ id: 9, path: '/mnt/x' })!.name).toBe('/mnt/x');
		expect(toCloudTask({ id: 9 })!.name).toBe('task 9');
		expect(toCloudTask({ description: 'no id' })).toBeNull();
	});
	it('has no job when TrueNAS gives none', () => {
		expect(toJob(null)).toBeNull();
		expect(toJob({})).toBeNull();
	});
	it('keeps "could not read" apart from "no tasks"', () => {
		const r = toSyncTasks({ cloud: null, rsync: [], problems: ['x'], now: NOW });
		expect(r.cloud).toBeNull();
		expect(r.rsync).toEqual([]);
	});
});

describe('the queries', () => {
	it('never ask for a login, a password, a script, arguments or a key', () => {
		for (const fields of [[...CLOUDSYNC_FIELDS] as string[], [...RSYNC_FIELDS] as string[]]) {
			for (const bad of ['credentials', 'credentials.provider', 'attributes', 'encryption_password', 'encryption_salt', 'pre_script', 'post_script', 'args', 'extra', 'ssh_credentials', 'ssh_credentials.attributes', 'job']) expect(fields).not.toContain(bad);
			expect(fields.some((f) => /private_key|password|secret|provider\.(key|token|account)|arguments/.test(f))).toBe(false);
		}
		expect(cloudsyncQuery()[1]).toMatchObject({ select: [...CLOUDSYNC_FIELDS] });
		expect(rsyncQuery()[1]).toMatchObject({ select: [...RSYNC_FIELDS] });
	});
	it('are reads on the allowlist, and nothing that changes or runs a task is', () => {
		expect(isReadMethod('cloudsync.query')).toBe(true);
		expect(isReadMethod('rsynctask.query')).toBe(true);
		for (const m of ['cloudsync.create', 'cloudsync.update', 'cloudsync.delete', 'cloudsync.sync', 'cloudsync.sync_onetime', 'cloudsync.abort', 'cloudsync.restore', 'cloudsync.credentials.query', 'cloudsync.list_buckets', 'cloudsync.list_directory', 'rsynctask.create', 'rsynctask.update', 'rsynctask.delete', 'rsynctask.run']) expect(isReadMethod(m)).toBe(false);
	});
});
