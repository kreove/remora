import { describe, expect, it } from 'vitest';
import { checkWritable, coverage, datasetKey, NOT_WRITABLE, parseRules, parseSeed, withRule, type WritableRule } from './writable.ts';

describe('dataset names', () => {
	it('accepts datasets below a pool, tidied', () => {
		expect(datasetKey('vault/media')).toBe('vault/media');
		expect(datasetKey(' /vault/media/ ')).toBe('vault/media');
		expect(datasetKey('minivault/container-data/arr-stack-data')).toBe('minivault/container-data/arr-stack-data');
	});
	it('refuses pools, system datasets and nonsense', () => {
		expect(() => datasetKey('vault')).toThrow(/pool itself/);
		expect(() => datasetKey('/')).toThrow(/pool itself/);
		expect(() => datasetKey('vault/.system')).toThrow(/System datasets/);
		expect(() => datasetKey('vault/ix-apps/x')).toThrow(/System datasets/);
		for (const bad of ['vault/..', 'vault/a\\b', 'vault/', 5, null, undefined, 'vault/-x']) expect(() => datasetKey(bad)).toThrow();
	});
});

describe('rules', () => {
	it('parses a list and refuses anything else in it', () => {
		expect(parseRules([{ dataset: 'vault/media', children: true }, { dataset: '/minivault/downloads/', children: false }])).toEqual([
			{ dataset: 'vault/media', children: true },
			{ dataset: 'minivault/downloads', children: false }
		]);
		expect(() => parseRules({})).toThrow(/must be a list/);
		expect(() => parseRules([{ dataset: 'vault/media' }])).toThrow(/children/);
		expect(() => parseRules([{ dataset: 'vault/media', children: true, deny: true }])).toThrow(/Not accepted here: deny/);
		expect(() => parseRules([{ dataset: 'vault/media', children: true }, { dataset: 'vault/media', children: false }])).toThrow(/twice/);
		expect(() => parseRules(Array.from({ length: 101 }, (_, i) => ({ dataset: `vault/d${i}`, children: false })))).toThrow(/At most 100/);
		expect(() => parseRules([null])).toThrow();
	});
	it('reads the first-start seed, a trailing * meaning "and the datasets below"', () => {
		expect(parseSeed('minivault/remora-scratch, minivault/downloads,vault/media*')).toEqual([
			{ dataset: 'minivault/remora-scratch', children: false },
			{ dataset: 'minivault/downloads', children: false },
			{ dataset: 'vault/media', children: true }
		]);
		expect(parseSeed(undefined)).toEqual([]);
		expect(parseSeed('')).toEqual([]);
		expect(() => parseSeed('vault*')).toThrow(/pool itself/);
	});
	it('adds, changes and removes one dataset, keeping the list sorted', () => {
		const start: WritableRule[] = [{ dataset: 'vault/media', children: true }];
		expect(withRule(start, 'minivault/downloads', true, false)).toEqual([
			{ dataset: 'minivault/downloads', children: false },
			{ dataset: 'vault/media', children: true }
		]);
		expect(withRule(start, 'vault/media', true, false)).toEqual([{ dataset: 'vault/media', children: false }]);
		expect(withRule(start, 'vault/media', false, false)).toEqual([]);
		expect(withRule(start, 'vault/other', false, false)).toEqual(start);
	});
});

describe('coverage by name', () => {
	const rules: WritableRule[] = [
		{ dataset: 'vault/media', children: true },
		{ dataset: 'minivault/downloads', children: false }
	];
	it('is direct for a listed dataset, inherited for children of one that includes them', () => {
		expect(coverage(rules, 'vault/media')).toEqual({ rule: rules[0], direct: true });
		expect(coverage(rules, 'vault/media/movies')).toEqual({ rule: rules[0], direct: false });
		expect(coverage(rules, 'minivault/downloads')).toEqual({ rule: rules[1], direct: true });
		expect(coverage(rules, 'minivault/downloads/sub')).toEqual({ rule: null, direct: false });
		expect(coverage(rules, 'vault/medias')).toEqual({ rule: null, direct: false });
		expect(coverage(rules, 'vault')).toEqual({ rule: null, direct: false });
	});
});

describe('checkWritable', () => {
	const mounts = new Set(['/vault/media', '/vault/media/movies', '/minivault/downloads']);
	const isMount = async (rel: string) => mounts.has(rel);
	const withChildren: WritableRule[] = [{ dataset: 'vault/media', children: true }];
	const noChildren: WritableRule[] = [{ dataset: 'vault/media', children: false }];

	it('allows the dataset and everything below it when children are included', async () => {
		for (const p of ['/vault/media', '/vault/media/x', '/vault/media/movies', '/vault/media/movies/a/b']) expect(await checkWritable(withChildren, p, isMount)).toBeNull();
	});
	it('refuses anything not on the list', async () => {
		expect(await checkWritable(withChildren, '/vault/books', isMount)).toBe(NOT_WRITABLE);
		expect(await checkWritable(withChildren, '/vault/medias/x', isMount)).toBe(NOT_WRITABLE);
		expect(await checkWritable(withChildren, '/vault', isMount)).toBe(NOT_WRITABLE);
		expect(await checkWritable([], '/vault/media', isMount)).toBe(NOT_WRITABLE);
		expect(await checkWritable(withChildren, '/', isMount)).toBe(NOT_WRITABLE);
	});
	it('without children, allows the dataset and its plain folders but not a child dataset', async () => {
		expect(await checkWritable(noChildren, '/vault/media', isMount)).toBeNull();
		expect(await checkWritable(noChildren, '/vault/media/plain/deeper', isMount)).toBeNull();
		expect(await checkWritable(noChildren, '/vault/media/movies', isMount)).toMatch(/dataset of its own/);
		expect(await checkWritable(noChildren, '/vault/media/movies/a/b', isMount)).toMatch(/\/vault\/media\/movies is a dataset of its own/);
	});
	it('lets a deeper rule open a child dataset the parent rule excludes', async () => {
		const both: WritableRule[] = [...noChildren, { dataset: 'vault/media/movies', children: false }];
		expect(await checkWritable(both, '/vault/media/movies/a', isMount)).toBeNull();
		expect(await checkWritable(both, '/vault/media/shows', async (r) => r === '/vault/media/shows')).toMatch(/dataset of its own/);
	});
	it('only looks at mount points below a rule without children', async () => {
		const asked: string[] = [];
		const spy = async (rel: string) => (asked.push(rel), false);
		await checkWritable(withChildren, '/vault/media/a/b', spy);
		expect(asked).toEqual([]);
		await checkWritable(noChildren, '/vault/media/a/b', spy);
		expect(asked).toEqual(['/vault/media/a', '/vault/media/a/b']);
	});
});
