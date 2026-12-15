import { describe, expect, it } from 'vitest';
import { MIN_QUOTA, quotaFill, quotaSizeProblem, quotaTargetProblem, sortQuotaRows, type AccountQuotaRow } from './quota.ts';

describe('who and how much', () => {
	it('takes a uid, gid or name, and never root', () => {
		expect(quotaTargetProblem('USER', '1000')).toBeNull();
		expect(quotaTargetProblem('USER', 'nfs_user')).toBeNull();
		expect(quotaTargetProblem('GROUP', 'ADdomain users')).toBeNull();
		expect(quotaTargetProblem('USER', 'AD\\kim')).toBeNull();
		expect(quotaTargetProblem('USER', '0')).toMatch(/Root/);
		expect(quotaTargetProblem('USER', ' Root ')).toMatch(/Root/);
		expect(quotaTargetProblem('USER', '')).toMatch(/Pick a user/);
		expect(quotaTargetProblem('GROUP', '  ')).toMatch(/Pick a group/);
		expect(quotaTargetProblem('USER', '99999999999')).toMatch(/uid/);
		expect(quotaTargetProblem('GROUP', 'a\nb')).toMatch(/not a name/);
		expect(quotaTargetProblem('USER', 'x'.repeat(300))).toMatch(/not a name/);
	});

	it('wants at least 1 MiB', () => {
		expect(quotaSizeProblem(MIN_QUOTA)).toBeNull();
		expect(quotaSizeProblem(MIN_QUOTA - 1)).toMatch(/1 MiB/);
		expect(quotaSizeProblem(0)).toMatch(/number of bytes/);
		expect(quotaSizeProblem(1.5)).toMatch(/number of bytes/);
	});
});

describe('rows', () => {
	const r = (name: string, used: number, quota: number | null): AccountQuotaRow => ({ kind: 'USER', id: used, name, used, quota });
	it('lists the ones with a quota first, then the largest', () => {
		expect(sortQuotaRows([r('a', 5, null), r('b', 1, 10), r('c', 9, null), r('d', 7, 20)]).map((x) => x.name)).toEqual(['d', 'b', 'c', 'a']);
	});
	it('says how full a quota is', () => {
		expect(quotaFill({ used: 5, quota: 10 })).toBe(0.5);
		expect(quotaFill({ used: 5, quota: null })).toBeNull();
	});
});
