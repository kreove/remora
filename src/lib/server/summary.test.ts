import { describe, expect, it } from 'vitest';
import type { SpaceForecast } from '../space.ts';
import { composeSummary, poolLine, type SummaryData, type SummaryPool } from './summary.ts';

const GiB = 1024 ** 3;
const TiB = 1024 ** 4;
const NOW = Date.UTC(2026, 11, 7, 7, 0);
const fc = (state: SpaceForecast['state'], daysLeft: number | null = null): SpaceForecast => ({ state, perDay: 1, days: 10, daysLeft, fullAt: null });
const pool = (extra: Partial<SummaryPool> = {}): SummaryPool => ({ name: 'vault', usedFraction: 0.96, left: 1.85 * TiB, change7: 12 * GiB, change30: -3 * GiB, forecast: fc('ok', 120), ...extra });
const data = (extra: Partial<SummaryData> = {}): SummaryData => ({ host: 'file03', pools: [pool()], attention: [], update: null, apps: [], nfsClients: 17, problems: [], ...extra });

describe('poolLine', () => {
	it('says how full, how much is left, how it changed and when it runs out', () => {
		expect(poolLine(pool())).toBe('vault: 96% full; 1.85 TiB left for data; +12.0 GiB in 7 days, −3.00 GiB in 30 days; forecast: full in about 4 months');
	});
	it('is honest about what it does not know', () => {
		expect(poolLine(pool({ change7: null, change30: null, forecast: fc('too-little') }))).toBe('vault: 96% full; 1.85 TiB left for data; forecast: needs a few more days of history');
		expect(poolLine(pool({ forecast: fc('flat') }))).toMatch(/forecast: not growing$/);
		expect(poolLine(pool({ forecast: fc('shrinking') }))).toMatch(/forecast: shrinking$/);
		expect(poolLine(pool({ forecast: null, usedFraction: null, left: null, change7: null, change30: null }))).toBe('vault:; no forecast yet');
		expect(poolLine(pool({ forecast: fc('ok', 0.4) }))).toMatch(/full within a day$/);
	});
});

describe('composeSummary', () => {
	it('is short and quiet when nothing needs a look', () => {
		const m = composeSummary(data(), NOW);
		expect(m.subject).toBe('[Remora] file03: weekly summary, all quiet');
		expect(m.text).toMatch(/Weekly summary for file03, 2026-12-07/);
		expect(m.text).toMatch(/Needs a look\n- Nothing this week\./);
		expect(m.text).toMatch(/TrueNAS: up to date/);
		expect(m.text).toMatch(/Apps: all up to date/);
		expect(m.text).toMatch(/17 NFS clients are connected\./);
	});

	it('lists what needs a look, the updates and what could not be read', () => {
		const m = composeSummary(data({ attention: ['Pool vault is 96% full'], update: '25.10.9', apps: [{ name: 'plex', to: '1.2.3' }, { name: 'sonarr', to: null }], nfsClients: 1, problems: ['Network: timed out'] }), NOW);
		expect(m.subject).toBe('[Remora] file03: weekly summary, 1 thing to look at');
		expect(m.text).toMatch(/- Pool vault is 96% full/);
		expect(m.text).toMatch(/TrueNAS: 25\.10\.9 is available/);
		expect(m.text).toMatch(/Apps with an update: plex \(1\.2\.3\), sonarr/);
		expect(m.text).toMatch(/1 NFS client is connected\./);
		expect(m.text).toMatch(/Could not be read this time:\n- Network: timed out/);
	});

	it('copes with no pools', () => {
		expect(composeSummary(data({ pools: [], nfsClients: null }), NOW).text).toMatch(/- no pools were read/);
	});
});
