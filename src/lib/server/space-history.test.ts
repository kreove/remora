import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SpaceSample } from '../space.ts';
import { KEEP_MS, SAMPLE_GAP_MS, SpaceHistory } from './space-history.ts';

const NOW = Date.UTC(2026, 11, 7);
const sample = (t: number): SpaceSample => ({ t, pools: { vault: [1, 2, 3, 4] }, datasets: { vault: 1 } });

let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'remora-space-'));
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe('SpaceHistory', () => {
	it('keeps samples in memory without a file and says so', async () => {
		const h = SpaceHistory.memory();
		expect(await h.record(sample(NOW))).toBe(true);
		expect(h.samples()).toHaveLength(1);
		expect(h.note).toMatch(/REMORA_SPACE_FILE/);
	});

	it('records at most one sample per gap', async () => {
		const h = SpaceHistory.memory();
		await h.record(sample(NOW));
		expect(await h.record(sample(NOW + SAMPLE_GAP_MS - 1))).toBe(false);
		expect(h.due(NOW + SAMPLE_GAP_MS - 1)).toBe(false);
		expect(await h.record(sample(NOW + SAMPLE_GAP_MS))).toBe(true);
		expect(h.samples()).toHaveLength(2);
		expect(h.since).toBe(NOW);
	});

	it('writes each sample to the file and reads them back after a restart', async () => {
		const file = path.join(dir, 'space.jsonl');
		const a = await SpaceHistory.open(file, () => {}, NOW);
		await a.record(sample(NOW));
		await a.record(sample(NOW + SAMPLE_GAP_MS));
		expect((await readFile(file, 'utf8')).trim().split('\n')).toHaveLength(2);
		const b = await SpaceHistory.open(file, () => {}, NOW + SAMPLE_GAP_MS);
		expect(b.samples().map((s) => s.t)).toEqual([NOW, NOW + SAMPLE_GAP_MS]);
		expect(b.note).toBeNull();
	});

	it('drops damaged lines and samples older than the keep time, and tidies the file', async () => {
		const file = path.join(dir, 'space.jsonl');
		await writeFile(file, [JSON.stringify(sample(NOW - KEEP_MS - 1)), 'not json', JSON.stringify({ t: 'x' }), JSON.stringify(sample(NOW - 1000))].join('\n') + '\n');
		const h = await SpaceHistory.open(file, () => {}, NOW);
		expect(h.samples().map((s) => s.t)).toEqual([NOW - 1000]);
		expect((await readFile(file, 'utf8')).trim().split('\n')).toHaveLength(1);
	});

	it('keeps working in memory when the file can not be written', async () => {
		// a directory where the file should be
		const file = path.join(dir, 'blocked');
		await (await import('node:fs/promises')).mkdir(file);
		const h = await SpaceHistory.open(file, () => {}, NOW);
		expect(h.note).toMatch(/can't be read/);
		expect(await h.record(sample(NOW))).toBe(true);
		expect(h.samples()).toHaveLength(1);
	});

	it('starts empty when the file does not exist yet', async () => {
		const h = await SpaceHistory.open(path.join(dir, 'new.jsonl'), () => {}, NOW);
		expect(h.samples()).toEqual([]);
		expect(h.due(NOW)).toBe(true);
	});
});
