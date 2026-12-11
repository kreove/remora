import { describe, expect, it } from 'vitest';
import { mainFirst, planSync } from './registry-plan.ts';
import type { StoredServer } from './servers-store.ts';

const server = (id: string, o: Partial<StoredServer> = {}): StoredServer => ({ id, name: id, host: `${id}.lan`, fingerprint: '', readKey: 'k'.repeat(20), writeKey: null, ...o });
const entries = (...list: Array<[string, StoredServer | null]>) => new Map(list.map(([id, stored]) => [id, { stored }]));

describe('planSync with a main server from the deployment', () => {
	const env = entries(['primary', null], ['file02', server('file02')]);

	it('changes nothing when the file matches', () => {
		expect(planSync(env, [server('file02')], false)).toEqual({ drop: [], add: [], placeholder: false });
	});

	it('connects a new server, reconnects a changed one and stops a removed one', () => {
		expect(planSync(env, [server('file02'), server('nas3')], false).add.map((s) => s.id)).toEqual(['nas3']);
		expect(planSync(env, [server('file02', { host: 'other.lan' })], false)).toMatchObject({ drop: [{ id: 'file02', reason: 'changed' }], add: [{ id: 'file02' }] });
		expect(planSync(env, [], false)).toMatchObject({ drop: [{ id: 'file02', reason: 'removed' }], add: [] });
	});

	it('ignores a server called primary in the file: the deployment wins', () => {
		const plan = planSync(env, [server('file02'), server('primary')], false);
		expect(plan).toEqual({ drop: [], add: [], placeholder: false });
	});
});

describe('planSync with no server in the deployment', () => {
	const empty = entries(['primary', null]);

	it('keeps the placeholder while no server is the main one', () => {
		expect(planSync(empty, [], true)).toEqual({ drop: [], add: [], placeholder: false });
		const withOther = planSync(empty, [server('file02')], true);
		expect(withOther).toMatchObject({ drop: [], placeholder: false });
		expect(withOther.add.map((s) => s.id)).toEqual(['file02']);
	});

	it('lets a server called primary replace the placeholder', () => {
		const plan = planSync(empty, [server('primary')], true);
		expect(plan.drop).toEqual([{ id: 'primary', reason: 'main' }]);
		expect(plan.add.map((s) => s.id)).toEqual(['primary']);
		expect(plan.placeholder).toBe(false);
	});

	it('reconnects the main server when it changes and gives the place back to a placeholder when it is removed', () => {
		const main = server('primary');
		const running = entries(['primary', main], ['file02', server('file02')]);
		expect(planSync(running, [main, server('file02')], true)).toEqual({ drop: [], add: [], placeholder: false });
		expect(planSync(running, [{ ...main, host: 'new.lan' }, server('file02')], true)).toMatchObject({ drop: [{ id: 'primary', reason: 'changed' }], placeholder: false });
		expect(planSync(running, [server('file02')], true)).toEqual({ drop: [{ id: 'primary', reason: 'removed' }], add: [], placeholder: true });
	});
});

describe('mainFirst', () => {
	it('puts the main server first and keeps the order of the rest', () => {
		expect(mainFirst(['file02', 'nas3', 'primary'])).toEqual(['primary', 'file02', 'nas3']);
		expect(mainFirst(['file02'])).toEqual(['file02']);
	});
});
