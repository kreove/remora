import { describe, expect, it } from 'vitest';
import { replicationQuery, REPLICATION_FIELDS } from './queries.ts';
import { toReplication, toTask } from './replication.ts';
import { isReadMethod } from './truenas/allowlist.ts';

const NOW = Date.UTC(2026, 11, 16);

const raw = {
	id: 4,
	name: 'media offsite',
	enabled: true,
	direction: 'PUSH',
	transport: 'SSH',
	ssh_credentials: { name: 'offsite', attributes: { host: 'offsite.lan', port: 2222, username: 'repl', private_key: 'SECRET-KEY' } },
	source_datasets: ['vault/media'],
	target_dataset: 'backup/media',
	recursive: true,
	exclude: ['vault/media/tmp'],
	auto: true,
	schedule: null,
	periodic_snapshot_tasks: [{ id: 9, dataset: 'vault/media', enabled: true, naming_schema: 'auto-%Y-%m-%d_%H-%M' }],
	also_include_naming_schema: ['manual-%Y'],
	retention_policy: 'CUSTOM',
	lifetime_value: 3,
	lifetime_unit: 'MONTH',
	properties: true,
	readonly: 'SET',
	compression: 'LZ4',
	speed_limit: 1_000_000,
	retries: 3,
	encryption: true,
	encryption_key: 'ENC-KEY',
	state: { state: 'FINISHED', datetime: { $date: NOW - 3600_000 }, last_snapshot: 'vault/media@auto-2026-12-16_00-00' },
	job: { id: 77, state: 'RUNNING', progress: { percent: 41.5, description: 'Sending' }, time_started: { $date: NOW - 60_000 }, arguments: ['SECRET-ARG'] }
};

describe('toTask', () => {
	it('shapes a task and carries no secret', () => {
		const t = toTask(raw)!;
		expect(t).toMatchObject({
			id: 4,
			name: 'media offsite',
			direction: 'PUSH',
			peer: { credential: 'offsite', host: 'offsite.lan', port: 2222, username: 'repl' },
			targetDataset: 'backup/media',
			trigger: 'after its snapshot tasks run',
			retention: 'keeps 3 months',
			encrypted: true,
			compression: 'LZ4',
			speedLimit: 1_000_000
		});
		expect(t.namingSchemas).toEqual(['manual-%Y', 'auto-%Y-%m-%d_%H-%M']);
		expect(t.run).toMatchObject({ state: 'RUNNING', percent: 41.5, description: 'Sending' });
		expect(t.state.lastSnapshot).toBe('vault/media@auto-2026-12-16_00-00');
		const out = JSON.stringify(t);
		expect(out).not.toContain('SECRET');
		expect(out).not.toContain('ENC-KEY');
	});
	it('reads a pull task by its own naming schema, and skips a row with no name', () => {
		const t = toTask({ ...raw, direction: 'PULL', naming_schema: ['pull-%Y'], periodic_snapshot_tasks: [] })!;
		expect(t.namingSchemas).toEqual(['pull-%Y']);
		expect(toTask({ id: 1 })).toBeNull();
		expect(toTask(null)).toBeNull();
	});
	it('counts only a job that is still running or waiting: TrueNAS keeps the last job after it finished', () => {
		for (const state of ['RUNNING', 'WAITING']) expect(toTask({ ...raw, job: { id: 1, state } })!.run).toMatchObject({ state });
		for (const state of ['SUCCESS', 'FAILED', 'ABORTED']) expect(toTask({ ...raw, job: { id: 1, state, progress: { percent: 100 } } })!.run, state).toBeNull();
		// a job with no state at all is taken as running, the careful way round
		expect(toTask({ ...raw, job: { id: 1 } })!.run).toMatchObject({ state: 'RUNNING' });
	});

	it('has no run when there is no job', () => {
		expect(toTask({ ...raw, job: null })!.run).toBeNull();
	});
});

describe('toReplication', () => {
	it('keeps "could not read" apart from "no tasks"', () => {
		expect(toReplication({ tasks: null, config: null, problems: ['x'], now: NOW }).tasks).toBeNull();
		expect(toReplication({ tasks: [], config: { max_parallel_replication_tasks: null }, problems: [], now: NOW })).toMatchObject({ tasks: [], config: { maxParallel: null } });
	});
});

describe('the query', () => {
	it('never asks for a key, the credential as a whole or the job as a whole', () => {
		const fields = [...REPLICATION_FIELDS] as string[];
		for (const bad of ['encryption_key', 'encryption_key_location', 'encryption_key_format', 'ssh_credentials', 'ssh_credentials.attributes', 'job']) expect(fields).not.toContain(bad);
		expect(fields.some((f) => f.includes('private_key') || f.includes('arguments'))).toBe(false);
		expect(replicationQuery()[1]).toMatchObject({ select: fields });
	});
	it('reads replication on the allowlist, and no replication method that changes anything is a read', () => {
		expect(isReadMethod('replication.query')).toBe(true);
		expect(isReadMethod('replication.config.config')).toBe(true);
		for (const m of ['replication.create', 'replication.update', 'replication.delete', 'replication.run', 'replication.run_onetime', 'replication.restore', 'replication.config.update']) expect(isReadMethod(m)).toBe(false);
	});
});
