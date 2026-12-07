import { describe, expect, it } from 'vitest';
import { toQuotaRows } from './quotas.ts';

const size = (n: number) => ({ parsed: n, rawvalue: String(n), value: String(n), source: 'LOCAL' });
const level = (n: number, source = 'LOCAL') => ({ value: String(n), rawvalue: String(n), source });

describe('toQuotaRows', () => {
	it('reads a quota, with TrueNAS default levels when the dataset sets none', () => {
		const rows = toQuotaRows([{ id: 'minivault/iso_files', quota: size(268435456000), refquota: size(0), used: size(204970620624), referenced: size(204970620624), user_properties: {} }]);
		expect(rows).toEqual([{ dataset: 'minivault/iso_files', kind: 'quota', limit: 268435456000, used: 204970620624, warnAt: 80, criticalAt: 95 }]);
	});

	it('reads the levels from the user properties, set on the dataset or inherited, and counts 0 as switched off', () => {
		const rows = toQuotaRows([
			{ id: 'vault/object-storage', quota: size(100), refquota: size(50), used: size(10), referenced: size(5), user_properties: { quota_warning: level(99), quota_critical: level(99, 'INHERITED'), refquota_warning: level(0), refquota_critical: level(90) } }
		]);
		expect(rows).toEqual([
			{ dataset: 'vault/object-storage', kind: 'quota', limit: 100, used: 10, warnAt: 99, criticalAt: 99 },
			{ dataset: 'vault/object-storage', kind: 'refquota', limit: 50, used: 5, warnAt: null, criticalAt: 90 }
		]);
	});

	it('measures a quota against used and a refquota against referenced', () => {
		const [q, r] = toQuotaRows([{ id: 'a/b', quota: size(1000), refquota: size(500), used: size(900), referenced: size(100), user_properties: {} }]);
		expect([q!.used, r!.used]).toEqual([900, 100]);
	});

	it('skips datasets without a quota, system datasets and rows it cannot make sense of', () => {
		const rows = toQuotaRows([
			{ id: 'vault', quota: size(0), refquota: size(0), used: size(5), referenced: size(5), user_properties: {} },
			{ id: 'vault/.system', quota: size(100), used: size(5), referenced: size(5), user_properties: {} },
			{ id: 'vault/ix-apps', quota: size(100), used: size(5), referenced: size(5), user_properties: {} },
			{ id: 'vault/x', quota: size(100), used: null, referenced: null, user_properties: {} },
			null,
			'junk'
		]);
		expect(rows).toEqual([]);
		expect(toQuotaRows(undefined)).toEqual([]);
	});

	it('ignores a level that is not a whole percent', () => {
		const [q] = toQuotaRows([{ id: 'a/b', quota: size(100), used: size(1), user_properties: { quota_warning: level(150), quota_critical: { value: 'x' } } }]);
		expect([q!.warnAt, q!.criticalAt]).toEqual([80, 95]);
	});
});
