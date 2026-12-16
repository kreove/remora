import { describe, expect, it } from 'vitest';
import { fuzzyScore, PAGES, rankCommands } from './palette.ts';

describe('fuzzyScore', () => {
	it('matches subsequences and rejects non-matches', () => {
		expect(fuzzyScore('dts', 'Datasets')).not.toBeNull();
		expect(fuzzyScore('xyz', 'Datasets')).toBeNull();
	});
	it('prefers word starts and consecutive characters', () => {
		expect(fuzzyScore('med', 'vault/media')!).toBeGreaterThan(fuzzyScore('med', 'vault/time-machine-data')!);
	});
});

describe('rankCommands', () => {
	it('ranks pages by title and keywords', () => {
		expect(rankCommands('data', PAGES)[0]?.id).toBe('page:datasets');
		expect(rankCommands('warn', PAGES)[0]?.id).toBe('page:alerts');
		expect(rankCommands('', PAGES)).toHaveLength(Math.min(PAGES.length, 12));
	});
});
