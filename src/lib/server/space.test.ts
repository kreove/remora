import { describe, expect, it } from 'vitest';
import type { SpaceSample } from '../space.ts';
import { toSample, toSpace } from './space.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 7);
const GIB = 1024 ** 3;
const p = (n: number) => ({ parsed: n, rawvalue: String(n), value: String(n), source: 'NONE' });

function ds(name: string, o: { used: number; children?: number; own?: number; snaps?: number; avail?: number; ref?: number; type?: string }) {
	return {
		id: name,
		name,
		pool: name.split('/')[0],
		type: o.type ?? 'FILESYSTEM',
		used: p(o.used),
		available: p(o.avail ?? 0),
		usedbydataset: p(o.own ?? o.used - (o.children ?? 0) - (o.snaps ?? 0)),
		usedbysnapshots: p(o.snaps ?? 0),
		usedbychildren: p(o.children ?? 0),
		usedbyrefreservation: p(o.ref ?? 0)
	};
}

const POOLS = [{ name: 'vault', size: 80 * GIB, allocated: 70 * GIB, free: 10 * GIB }];
const ROWS = [
	ds('vault', { used: 60 * GIB, children: 59.9 * GIB, avail: 4 * GIB }),
	ds('vault/media', { used: 59.9 * GIB, children: 40 * GIB }),
	ds('vault/media/shows', { used: 40 * GIB, snaps: 1 * GIB }),
	ds('vault/zv', { used: 0.1 * GIB, type: 'VOLUME' })
];

describe('toSample', () => {
	it('records the usable figures of each pool and what each dataset holds itself', () => {
		const s = toSample(POOLS, ROWS, NOW);
		expect(s.pools.vault).toEqual([60 * GIB, 64 * GIB, 70 * GIB, 80 * GIB]);
		expect(s.datasets['vault/media/shows']).toBe(40 * GIB);
		expect(s.datasets['vault/media']).toBeCloseTo(19.9 * GIB, -3);
		// every byte once: the pieces add up to the pool's used
		const sum = Object.values(s.datasets).reduce((a, b) => a + b, 0);
		expect(sum).toBeCloseTo(60 * GIB + 0.1 * GIB, -4);
	});

	it('skips a pool that has no root dataset row', () => {
		expect(toSample([{ name: 'ghost' }], ROWS, NOW).pools).toEqual({});
	});
});

describe('toSpace', () => {
	const history = (): SpaceSample[] =>
		Array.from({ length: 41 }, (_, i) => ({
			t: NOW - (40 - i) * DAY,
			pools: { vault: [50 * GIB + i * 0.25 * GIB, 64 * GIB, 0, 0] as [number, number, number, number] },
			datasets: { 'vault/media/shows': 30 * GIB + i * 0.25 * GIB }
		}));

	it('ranks datasets by what they hold and gives each a share of the pool', () => {
		const r = toSpace({ pools: POOLS, datasets: ROWS, samples: [], historyNote: null }, NOW);
		const pool = r.pools[0]!;
		expect(pool.datasets.map((d) => d.name).slice(0, 2)).toEqual(['vault/media/shows', 'vault/media']);
		expect(pool.datasets[0]!.share).toBeCloseTo(40 / 60, 3);
		expect(pool.used).toBe(60 * GIB);
		expect(pool.left).toBe(4 * GIB);
		expect(pool.total).toBe(64 * GIB);
		expect(pool.size).toBe(80 * GIB);
		expect(pool.datasets.find((d) => d.name === 'vault/zv')!.type).toBe('VOLUME');
		expect(pool.forecast.state).toBe('too-little');
		expect(pool.datasets[0]!.change7).toBeNull();
		expect(r.recordingSince).toBeNull();
	});

	it('forecasts and measures change from the recorded history', () => {
		const r = toSpace({ pools: POOLS, datasets: ROWS, samples: history(), historyNote: null }, NOW);
		const pool = r.pools[0]!;
		expect(pool.forecast.state).toBe('ok');
		expect(pool.forecast.perDay!).toBeCloseTo(0.25 * GIB, -6);
		expect(pool.history.used).toHaveLength(41);
		expect(pool.history.times[0]).toBe(Math.round((NOW - 40 * DAY) / 1000));
		const shows = pool.datasets.find((d) => d.name === 'vault/media/shows')!;
		expect(shows.change7!).toBeCloseTo(40 * GIB - (30 * GIB + 33 * 0.25 * GIB), -6);
		expect(r.recordingSince).toBe(NOW - 40 * DAY);
	});

	it('adds facts: snapshots are small, reservations held back, one dataset dominates', () => {
		const r = toSpace({ pools: POOLS, datasets: [...ROWS, ds('vault/res', { used: 1 * GIB, ref: 1 * GIB })], samples: [], historyNote: 'not kept' }, NOW);
		const notes = r.pools[0]!.notes.join('\n');
		expect(notes).toContain('Snapshots are not what fills vault');
		expect(notes).toContain('held back by reservations');
		expect(notes).toContain('vault/media/shows alone holds');
		expect(r.historyNote).toBe('not kept');
	});

	it('copes with missing properties and unknown shapes', () => {
		const r = toSpace({ pools: [{ name: 'vault' }, null, 'x'], datasets: [{ name: 'vault' }, { id: 1 }, null], samples: [], historyNote: null }, NOW);
		expect(r.pools[0]!.used).toBe(0);
		expect(r.pools[0]!.datasets[0]!.share).toBe(0);
	});
});
