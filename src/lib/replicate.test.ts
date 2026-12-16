import { describe, expect, it } from 'vitest';
import { connectionName, firstSnapshotName, parentOf, replicationTaskName, sourceProblem, targetNameProblem, targetProblem } from './replicate.ts';

describe('names', () => {
	it('names the connection and the task so they are unique per target', () => {
		expect(connectionName('file02')).toBe('remora-to-file02');
		expect(replicationTaskName('minivault/remora-scratch', 'file02', 'tank/rk-copy')).toBe('minivault/remora-scratch to file02:tank/rk-copy');
		expect(replicationTaskName('a'.repeat(200), 'f', 't/x').length).toBe(120);
	});
	it('names the first snapshot in the naming schema, in UTC', () => {
		expect(firstSnapshotName(Date.UTC(2026, 11, 16, 15, 7))).toBe('auto-2026-12-16_15-07');
	});
	it('finds the parent', () => {
		expect(parentOf('tank/backups/x')).toBe('tank/backups');
	});
});

describe('targetNameProblem', () => {
	it('accepts a new dataset below a pool or another dataset', () => {
		expect(targetNameProblem('tank/rk-copy')).toBeNull();
		expect(targetNameProblem('tank/backups/file03.scratch')).toBeNull();
	});
	it('refuses a pool, odd names and system datasets', () => {
		expect(targetNameProblem('')).toMatch(/Give the dataset/);
		expect(targetNameProblem('tank')).toMatch(/pool itself/);
		expect(targetNameProblem('tank//x')).toMatch(/letters/);
		expect(targetNameProblem('tank/x/')).toMatch(/letters/);
		expect(targetNameProblem('tank/ba d')).toMatch(/letters/);
		expect(targetNameProblem('tank/.system')).toMatch(/letters|system/);
		expect(targetNameProblem('tank/ix-apps/x')).toMatch(/system dataset/);
		expect(targetNameProblem(`tank/${'x'.repeat(300)}`)).toMatch(/too long/);
	});
});

describe('sourceProblem and targetProblem', () => {
	it('refuses a missing, blocked or encrypted source', () => {
		expect(sourceProblem({ exists: false, blocked: null, encrypted: false })).toMatch(/does not exist/);
		expect(sourceProblem({ exists: true, blocked: 'This dataset is locked', encrypted: true })).toMatch(/locked/);
		expect(sourceProblem({ exists: true, blocked: null, encrypted: true })).toMatch(/encrypted/);
		expect(sourceProblem({ exists: true, blocked: null, encrypted: false })).toBeNull();
	});
	it('needs a connected target with SSH running, a usable parent and no dataset in the way', () => {
		const ok = { connected: true, parentUsable: true, targetExists: false, sshRunning: true };
		expect(targetProblem(ok, 'tank/x')).toBeNull();
		expect(targetProblem({ ...ok, connected: false }, 'tank/x')).toMatch(/not connected/);
		expect(targetProblem({ ...ok, sshRunning: false }, 'tank/x')).toMatch(/SSH service is not running/);
		expect(targetProblem({ ...ok, sshRunning: null }, 'tank/x')).toBeNull();
		expect(targetProblem({ ...ok, targetExists: true }, 'tank/x')).toMatch(/already exists.*never uses/);
		expect(targetProblem({ ...ok, parentUsable: false }, 'tank/a/x')).toMatch(/tank\/a does not exist/);
	});
});
