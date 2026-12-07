/**
 * Datasets with a quota, for the notifier: `pool.dataset.query` rows (with their user properties) become `QuotaRow`s that say how full
 * each quota is and at which percentage TrueNAS warns. Read defensively: a row that does not make sense is skipped, not guessed at.
 */
import { isProtectedDataset } from '../datasets.ts';
import { zfsParsed } from '../format.ts';
import { DEFAULT_QUOTA_CRITICAL, DEFAULT_QUOTA_WARNING, type QuotaRow } from '../watch.ts';

type Obj = Record<string, unknown>;

function bytes(raw: unknown): number | null {
	const v = zfsParsed(raw);
	const n = typeof v === 'string' ? Number(v) : v;
	return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
}

/** A level from the user properties (set on the dataset or inherited): whole percent; 0 switches the level off. */
function level(userProps: Obj, key: string, fallback: number): number | null {
	const p = userProps[key];
	if (!p || typeof p !== 'object') return fallback;
	const o = p as { rawvalue?: unknown; value?: unknown };
	const n = Number(o.rawvalue ?? o.value);
	if (!Number.isInteger(n) || n < 0 || n > 100) return fallback;
	return n === 0 ? null : n;
}

export function toQuotaRows(rows: unknown): QuotaRow[] {
	const out: QuotaRow[] = [];
	for (const raw of Array.isArray(rows) ? rows : []) {
		if (!raw || typeof raw !== 'object') continue;
		const d = raw as Obj;
		const dataset = typeof d.id === 'string' ? d.id : typeof d.name === 'string' ? d.name : null;
		if (!dataset || isProtectedDataset(dataset)) continue;
		const props = d.user_properties && typeof d.user_properties === 'object' ? (d.user_properties as Obj) : {};
		const quota = bytes(d.quota);
		const refquota = bytes(d.refquota);
		const used = bytes(d.used);
		const referenced = bytes(d.referenced);
		if (quota && quota > 0 && used !== null) {
			out.push({ dataset, kind: 'quota', limit: quota, used, warnAt: level(props, 'quota_warning', DEFAULT_QUOTA_WARNING), criticalAt: level(props, 'quota_critical', DEFAULT_QUOTA_CRITICAL) });
		}
		if (refquota && refquota > 0 && referenced !== null) {
			out.push({ dataset, kind: 'refquota', limit: refquota, used: referenced, warnAt: level(props, 'refquota_warning', DEFAULT_QUOTA_WARNING), criticalAt: level(props, 'refquota_critical', DEFAULT_QUOTA_CRITICAL) });
		}
	}
	return out;
}
