import { isQuotaKind, type AccountQuotaRow, type QuotaKind } from '../quota.ts';

/** TrueNAS's answer to `pool.dataset.get_quota` as rows; anything that is not a user or group entry with a numeric id is dropped. */
export function toAccountQuotaRows(raw: unknown, kind: QuotaKind): AccountQuotaRow[] {
	if (!Array.isArray(raw)) return [];
	const rows: AccountQuotaRow[] = [];
	for (const r of raw as Array<Record<string, unknown>>) {
		if (!r || typeof r !== 'object' || !isQuotaKind(r.quota_type) || r.quota_type !== kind || typeof r.id !== 'number') continue;
		rows.push({
			kind,
			id: r.id,
			name: typeof r.name === 'string' && r.name ? r.name : null,
			used: typeof r.used_bytes === 'number' ? r.used_bytes : 0,
			// "Absent if no quota is set"; a zero means the same.
			quota: typeof r.quota === 'number' && r.quota > 0 ? r.quota : null
		});
	}
	return rows;
}
