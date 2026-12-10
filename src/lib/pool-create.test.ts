import { describe, expect, it } from 'vitest';
import { checkDraft, groupUsable, poolNameProblem, splitIntoGroups, type FreeDisk, type PoolDraft } from './pool-create.ts';

const TB = 1000 ** 4;
const disk = (name: string, size = 14 * TB, type = 'HDD'): FreeDisk => ({ name, size, type, model: 'TEST', rotationrate: type === 'HDD' ? 7200 : null });
const free = ['sda', 'sdb', 'sdc', 'sdd', 'sde', 'sdf'].map((n) => disk(n));
const draft = (o: Partial<PoolDraft> = {}): PoolDraft => ({ name: 'tank', type: 'RAIDZ2', groups: [['sda', 'sdb', 'sdc', 'sdd']], ...o });

describe('poolNameProblem', () => {
	it('accepts ordinary names', () => {
		for (const n of ['tank', 'media2', 'big-pool', 'a.b_c', 'Tank']) expect(poolNameProblem(n), n).toBeNull();
	});
	it('refuses empty, long, odd and reserved names', () => {
		expect(poolNameProblem('')).toMatch(/Give the pool a name/);
		expect(poolNameProblem('a'.repeat(51))).toMatch(/at most 50/);
		expect(poolNameProblem('1tank')).toMatch(/starts with a letter/);
		expect(poolNameProblem('has space')).toMatch(/Use letters/);
		expect(poolNameProblem('../x')).toBeTruthy();
		for (const n of ['log', 'Cache', 'special', 'mirror', 'mirror1', 'raidz2', 'draid', 'spare', 'c0', 'c3pool', 'boot-pool']) expect(poolNameProblem(n), n).toMatch(/keeps for itself/);
	});
	it('refuses a name that is taken, whatever the case', () => {
		expect(poolNameProblem('vault', ['vault', 'minivault'])).toMatch(/already exists/);
		expect(poolNameProblem('Vault', ['vault'])).toMatch(/already exists/);
		expect(poolNameProblem('tank', ['vault'])).toBeNull();
	});
});

describe('groupUsable', () => {
	it('counts a mirror as one disk, RAIDZ as the data disks and a stripe as all of them', () => {
		expect(groupUsable('MIRROR', [4, 4, 4])).toBe(4);
		expect(groupUsable('RAIDZ1', [4, 4, 4])).toBe(8);
		expect(groupUsable('RAIDZ2', [4, 4, 4, 4])).toBe(8);
		expect(groupUsable('RAIDZ3', [4, 4, 4, 4, 4])).toBe(8);
		expect(groupUsable('STRIPE', [1, 2, 3])).toBe(6);
	});
	it('is limited by the smallest disk', () => {
		expect(groupUsable('RAIDZ1', [2, 4, 4])).toBe(4);
		expect(groupUsable('MIRROR', [2, 4])).toBe(2);
	});
});

describe('checkDraft', () => {
	it('passes a plain RAIDZ2 and says what it holds', () => {
		const c = checkDraft(draft(), free);
		expect(c.problems).toEqual([]);
		expect(c.rawBytes).toBe(4 * 14 * TB);
		expect(c.usableBytes).toBe(2 * 14 * TB);
	});
	it('adds up several groups', () => {
		const c = checkDraft(draft({ type: 'MIRROR', groups: [['sda', 'sdb'], ['sdc', 'sdd'], ['sde', 'sdf']] }), free);
		expect(c.problems).toEqual([]);
		expect(c.usableBytes).toBe(3 * 14 * TB);
		expect(c.warnings.join(' ')).toMatch(/3 groups/);
	});
	it('refuses too few disks for the layout', () => {
		expect(checkDraft(draft({ type: 'RAIDZ1', groups: [['sda', 'sdb']] }), free).problems.join(' ')).toMatch(/RAIDZ1 needs at least 3/);
		expect(checkDraft(draft({ type: 'MIRROR', groups: [['sda']] }), free).problems.join(' ')).toMatch(/Mirror needs at least 2/);
		expect(checkDraft(draft({ type: 'RAIDZ3', groups: [['sda', 'sdb', 'sdc', 'sdd']] }), free).problems.join(' ')).toMatch(/needs at least 5/);
	});
	it('lists each problem once, however many groups have it (one disk per mirror group gave the same line for every group)', () => {
		const c = checkDraft(draft({ type: 'MIRROR', groups: [['sda'], ['sdb'], ['sdc']] }), free);
		expect(c.problems).toHaveLength(new Set(c.problems).size);
		expect(c.problems.filter((p) => /needs at least 2/.test(p))).toHaveLength(1);
		const twice = checkDraft(draft({ type: 'MIRROR', groups: [['sda', 'sdb'], ['sda', 'sdb']] }), free);
		expect(twice.problems).toHaveLength(new Set(twice.problems).size);
	});

	it('refuses no disks, unequal groups, a disk twice and a disk TrueNAS did not offer', () => {
		expect(checkDraft(draft({ groups: [] }), free).problems.join(' ')).toMatch(/at least one disk/);
		expect(checkDraft(draft({ type: 'MIRROR', groups: [['sda', 'sdb'], ['sdc', 'sdd', 'sde']] }), free).problems.join(' ')).toMatch(/same number of disks/);
		expect(checkDraft(draft({ type: 'MIRROR', groups: [['sda', 'sdb'], ['sdb', 'sdc']] }), free).problems.join(' ')).toMatch(/sdb is picked twice/);
		const c = checkDraft(draft({ type: 'MIRROR', groups: [['sda', 'sdz']] }), free);
		expect(c.problems.join(' ')).toMatch(/sdz is not a free disk/);
		expect(c.usableBytes).toBeNull();
	});
	it('refuses a taken or reserved name and an unknown layout', () => {
		expect(checkDraft(draft({ name: 'vault' }), free, ['vault']).problems.join(' ')).toMatch(/already exists/);
		expect(checkDraft(draft({ name: 'mirror' }), free).problems.join(' ')).toMatch(/keeps for itself/);
		expect(checkDraft(draft({ type: 'DRAID1' as never }), free).problems.join(' ')).toMatch(/Pick a layout/);
	});
	it('allows a stripe only as one group and always warns that it has no redundancy', () => {
		const ok = checkDraft(draft({ type: 'STRIPE', groups: [['sda', 'sdb']] }), free);
		expect(ok.problems).toEqual([]);
		expect(ok.warnings.join(' ')).toMatch(/no redundancy/);
		expect(checkDraft(draft({ type: 'STRIPE', groups: [['sda'], ['sdb']] }), free).problems.join(' ')).toMatch(/one group/);
		expect(checkDraft(draft({ type: 'STRIPE', groups: [['sda']] }), free).warnings.join(' ')).toMatch(/single disk/);
	});
	it('warns about mixed sizes and types without refusing', () => {
		const mixed = [disk('sda', 4 * TB), disk('sdb', 14 * TB), disk('sdc', 14 * TB, 'SSD')];
		const c = checkDraft(draft({ type: 'RAIDZ1', groups: [['sda', 'sdb', 'sdc']] }), mixed);
		expect(c.problems).toEqual([]);
		expect(c.warnings.join(' ')).toMatch(/mixes disk sizes/);
		expect(c.warnings.join(' ')).toMatch(/mixes disk types/);
		expect(c.usableBytes).toBe(2 * 4 * TB);
	});
	it('warns about RAIDZ1 on large disks and very wide groups', () => {
		expect(checkDraft(draft({ type: 'RAIDZ1', groups: [['sda', 'sdb', 'sdc']] }), free).warnings.join(' ')).toMatch(/RAIDZ2 is safer/);
		const many = Array.from({ length: 14 }, (_, i) => disk(`d${i}`, 4 * TB));
		expect(checkDraft(draft({ type: 'RAIDZ2', groups: [many.map((d) => d.name)] }), many).warnings.join(' ')).toMatch(/very wide/);
	});
});

describe('splitIntoGroups', () => {
	it('cuts the picked disks into equal groups, smallest first', () => {
		const picked = [disk('sdc', 14 * TB), disk('sda', 4 * TB), disk('sdb', 4 * TB), disk('sdd', 14 * TB)];
		expect(splitIntoGroups(picked, 2)).toEqual([['sda', 'sdb'], ['sdc', 'sdd']]);
		expect(splitIntoGroups(picked, 4)).toEqual([['sda', 'sdb', 'sdc', 'sdd']]);
	});
	it('says null when they do not divide evenly or nothing is picked', () => {
		expect(splitIntoGroups([disk('a'), disk('b'), disk('c')], 2)).toBeNull();
		expect(splitIntoGroups([], 2)).toBeNull();
		expect(splitIntoGroups([disk('a')], 0)).toBeNull();
	});
});
