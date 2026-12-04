import { describe, expect, it } from 'vitest';
import { callKey, FixtureClient, localQuery } from './fixtures.ts';
import { MethodNotAllowed } from './allowlist.ts';

const rows = [
	{ id: 'vault/media', name: 'vault/media', pool: 'vault' },
	{ id: 'vault', name: 'vault', pool: 'vault' },
	{ id: 'minivault/Backups', name: 'minivault/Backups', pool: 'minivault' }
];

describe('localQuery', () => {
	it('orders, pages and selects', () => {
		expect(localQuery(rows, [], { order_by: ['name'], offset: 1, limit: 1, select: ['name'] })).toEqual([{ name: 'vault' }]);
	});
	it('matches regexes from the start, like Python re.match on TrueNAS', () => {
		expect(localQuery(rows, [['name', '~', '(?i)BACKUP']], { select: ['id'] })).toEqual([]);
		expect(localQuery(rows, [['name', '~', '(?i).*BACKUP']], { select: ['id'] })).toEqual([{ id: 'minivault/Backups' }]);
		expect(localQuery(rows, [['pool', '=', 'vault']], { select: ['id'] })).toHaveLength(2);
	});
	it('counts every row whatever the filters, as file03 does', () => {
		expect(localQuery(rows, [['pool', '=', 'vault']], { count: true })).toBe(3);
	});
});

describe('FixtureClient', () => {
	const client = new FixtureClient({
		meta: { apiVersion: 'v25.10.5', recordedAt: '2026-12-03T00:00:00Z', boxVersion: '25.10.5' },
		calls: [
			{ method: 'system.info', params: [], result: { version: '25.10.5' } },
			{ method: 'pool.query', params: [[], { select: ['name'] }], result: [{ name: 'vault' }] }
		],
		datasets: rows,
		events: []
	});

	it('answers recorded calls by exact params, falling back to the same method', async () => {
		expect(await client.call('system.info')).toEqual({ version: '25.10.5' });
		expect(await client.call('pool.query', [[], { select: ['name'] }])).toEqual([{ name: 'vault' }]);
		expect(await client.call('pool.query', [[], { select: ['other'] }])).toEqual([{ name: 'vault' }]);
	});

	it('pages datasets locally', async () => {
		expect(await client.call('pool.dataset.query', [[], { count: true }])).toBe(3);
	});

	it('still enforces the read-only allowlist', async () => {
		await expect(client.call('pool.create')).rejects.toBeInstanceOf(MethodNotAllowed);
	});

	it('builds keys independent of object key order', () => {
		expect(callKey('m', [{ a: 1, b: 2 }])).toBe(callKey('m', [{ b: 2, a: 1 }]));
	});
});
