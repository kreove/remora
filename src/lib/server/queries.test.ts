import { describe, expect, it } from 'vitest';
import { datasetCountQuery, datasetDescendantsQuery, datasetFilters, datasetTotal } from './queries.ts';
import { localQuery } from './truenas/fixtures.ts';

const rows = [
	{ id: 'minivault', name: 'minivault' },
	{ id: 'minivault/nvr_frigate', name: 'minivault/nvr_frigate' },
	{ id: 'minivault/backups', name: 'minivault/backups' },
	{ id: 'minivault/backups/veeam', name: 'minivault/backups/veeam' },
	{ id: 'vault', name: 'vault' }
];

describe('dataset search', () => {
	it('finds a substring anywhere in the name, ignoring case', () => {
		const hit = (q: string) => (localQuery(rows, datasetFilters(q), { select: ['id'] }) as Array<{ id: string }>).map((r) => r.id);
		expect(hit('FRIGATE')).toEqual(['minivault/nvr_frigate']);
		expect(hit('backups')).toEqual(['minivault/backups', 'minivault/backups/veeam']);
		expect(hit('a.b')).toEqual([]); // regex characters are literal
	});

	it('counts a search by listing the matches, because count: true ignores the filter', () => {
		const [filters, options] = datasetCountQuery('backups');
		expect(options).toMatchObject({ select: ['id'] });
		expect(options).not.toHaveProperty('count');
		expect(datasetTotal(localQuery(rows, filters ?? [], options as Record<string, unknown>))).toBe(2);
		expect(datasetCountQuery()).toEqual([[], expect.objectContaining({ count: true })]);
		expect(datasetTotal(36)).toBe(36);
	});

	it('lists the datasets below one dataset, not the ones that merely start alike', () => {
		const [filters, options] = datasetDescendantsQuery('minivault/backups');
		expect(localQuery(rows, filters ?? [], options as Record<string, unknown>)).toEqual([{ id: 'minivault/backups/veeam' }]);
		const below = datasetDescendantsQuery('minivault');
		expect(localQuery(rows, below[0] ?? [], below[1] as Record<string, unknown>)).toHaveLength(3);
	});
});
