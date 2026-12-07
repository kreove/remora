import { describe, expect, it } from 'vitest';
import { riskyRoles, toKeyReport } from './server-check.ts';

describe('riskyRoles', () => {
	it('lets read roles and Read-Only Administrator through and lists anything that can change things', () => {
		expect(riskyRoles(['READONLY_ADMIN', 'POOL_READ', 'SHARING_READ', 'ALERT_LIST_READ'])).toEqual([]);
		expect(riskyRoles(['READONLY_ADMIN', 'SHARING_SMB_WRITE', 'FULL_ADMIN', 'POOL_READ', 'DATASET_DELETE'])).toEqual(['SHARING_SMB_WRITE', 'FULL_ADMIN', 'DATASET_DELETE']);
	});
});

describe('toKeyReport', () => {
	it('reads the user and roles from an auth.me answer, sorted', () => {
		const r = toKeyReport({ pw_name: 'remora-reader', privilege: { roles: { $set: ['POOL_READ', 'READONLY_ADMIN', 'ACCOUNT_READ'] } } });
		expect(r).toEqual({ user: 'remora-reader', roles: ['ACCOUNT_READ', 'POOL_READ', 'READONLY_ADMIN'], risky: [] });
	});
	it('flags a key that can change things', () => {
		expect(toKeyReport({ pw_name: 'truenas_admin', privilege: { roles: { $set: ['FULL_ADMIN'] } } }).risky).toEqual(['FULL_ADMIN']);
	});
	it('copes with an answer that is not what was expected', () => {
		expect(toKeyReport(null)).toEqual({ user: '?', roles: [], risky: [] });
		expect(toKeyReport({ pw_name: 5, privilege: { roles: { $set: 'x' } } })).toEqual({ user: '?', roles: [], risky: [] });
	});
});
