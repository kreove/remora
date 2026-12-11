import { describe, expect, it } from 'vitest';
import { toFleetServer } from './fleet.ts';
import type { LiveSnapshot } from './live.ts';

const NOW = Date.UTC(2026, 11, 7);
const info = { id: 'nas2', name: 'Office NAS', host: 'nas2.lan', primary: false, fromDeployment: false };
const snap = (o: Record<string, unknown> = {}): LiveSnapshot =>
	({
		connection: { state: 'ready', host: 'nas2.lan', apiVersion: 'v25.10.5', typesGenerated: true, error: null, pinWarning: null, certificate: { expiresAt: NOW + 200 * 86_400_000, pinned: true }, writes: { enabled: true, reason: null } },
		system: { hostname: 'nas2', version: '25.10.8' },
		pools: [{ name: 'tank', status: 'ONLINE', healthy: true, size: 100, allocated: 50, free: 50, usable_left: 40 }],
		alerts: [],
		jobs: [],
		apps: [],
		realtime: [],
		snapshotTasks: [],
		smbShares: [],
		nfsShares: [],
		datasetsVersion: 0,
		snapshotsVersion: 0,
		...o
	}) as unknown as LiveSnapshot;

describe('toFleetServer', () => {
	it('summarises a healthy server without notes', () => {
		const s = toFleetServer(info, snap(), NOW);
		expect(s).toMatchObject({ id: 'nas2', name: 'Office NAS', state: 'ready', hostname: 'nas2', version: '25.10.8', canWrite: true, appUpdates: 0, runningJobs: 0, notes: [] });
		expect(s.pools).toEqual([{ name: 'tank', status: 'ONLINE', healthy: true, usedFraction: 0.5, usableLeft: 40 }]);
		expect(s.alerts).toEqual({ total: 0, red: 0 });
	});

	it('notes a full pool, a pool that is not online and a certificate that is about to end, each linked to that server', () => {
		const s = toFleetServer(
			info,
			snap({
				pools: [
					{ name: 'tank', status: 'ONLINE', healthy: true, size: 100, allocated: 96, free: 4, usable_left: 3 },
					{ name: 'scratch', status: 'DEGRADED', healthy: false, size: 100, allocated: 10, free: 90 }
				],
				connection: { ...snap().connection, certificate: { expiresAt: NOW + 5 * 86_400_000, pinned: true } }
			}),
			NOW
		);
		expect(s.notes.map((n) => [n.key, n.tone, n.href])).toEqual([
			['health:scratch', 'warn', '/s/nas2/zfs'],
			['space:tank', 'bad', '/s/nas2/space#pool-tank'],
			['cert', 'warn', '/s/nas2/network']
		]);
		expect(s.notes[1]!.text).toMatch(/Pool tank is 96% full/);
	});

	it('says when a server cannot be reached', () => {
		const s = toFleetServer(info, snap({ connection: { ...snap().connection, state: 'backoff', error: { kind: 'network', message: 'Connection refused', at: 1 }, writes: { enabled: false, reason: 'x' } } }), NOW);
		expect(s.state).toBe('backoff');
		expect(s.problem).toBe('Connection refused');
		expect(s.canWrite).toBe(false);
		expect(s.notes[0]).toEqual({ tone: 'bad', text: 'Connection refused', href: '/s/nas2', key: 'link' });
	});

	it('names the primary server in its links like any other', () => {
		const s = toFleetServer({ id: 'primary', name: 'file03', host: 'file03', primary: true, fromDeployment: true }, snap({ pools: [{ name: 'vault', status: 'FAULTED', healthy: false, size: 1, allocated: 0, free: 1 }] }), NOW);
		// always with the server in it, so a link from another server's page really goes to the primary
		expect(s.notes[0]!.href).toBe('/s/primary/zfs');
	});

	it('counts only alerts that are active and serious, and the apps and jobs that need attention', () => {
		const s = toFleetServer(
			info,
			snap({
				alerts: [{ level: 'CRITICAL', dismissed: false }, { level: 'WARNING', dismissed: false }, { level: 'CRITICAL', dismissed: true }, { level: 'INFO', dismissed: false }],
				apps: [{ upgrade_available: true }, { upgrade_available: false }],
				jobs: [{ state: 'RUNNING' }, { state: 'SUCCESS' }]
			}),
			NOW
		);
		expect(s.alerts).toEqual({ total: 2, red: 1 });
		expect(s.appUpdates).toBe(1);
		expect(s.runningJobs).toBe(1);
		expect(s.notes.map((n) => n.key)).toEqual(['alerts']);
	});
});
