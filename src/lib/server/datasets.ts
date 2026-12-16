/**
 * Turns the dataset queries into what the editor shows, and decides what may be changed or
 * deleted. A dataset is deletable only when it is empty of everything that could be lost
 * or break: children, snapshots, and anything TrueNAS says uses it (shares, apps, VMs).
 */
import { ALERT_KEYS, type AlertKey, type ChoiceKey, type DatasetDetail, type DatasetSettings, isProtectedDataset } from '../datasets.ts';
import { zfsParsed } from '../format.ts';

interface Prop {
	parsed?: unknown;
	value?: unknown;
	source?: unknown;
	source_info?: unknown;
}

function prop(raw: unknown): Prop | null {
	return raw && typeof raw === 'object' ? (raw as Prop) : null;
}

function bytes(raw: unknown): number | null {
	const v = zfsParsed(raw);
	const n = typeof v === 'string' ? Number(v) : v;
	return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}

const CHOICE_KEYS: ChoiceKey[] = ['compression', 'atime', 'readonly', 'snapdir', 'recordsize', 'sync', 'copies', 'exec'];

export interface DatasetFacts {
	raw: unknown;
	children: number;
	snapshots: number;
	attachments: unknown;
}

/** The key details of an encrypted dataset, from the query's own fields; null when it is not encrypted. */
export function toEncryption(d: Record<string, unknown>): DatasetDetail['encryption'] {
	if (!d.encrypted) return null;
	const text = (raw: unknown): string | null => {
		const v = prop(raw)?.value ?? (typeof raw === 'string' ? raw : null);
		return typeof v === 'string' && v ? v.toUpperCase() : null;
	};
	return {
		root: typeof d.encryption_root === 'string' && d.encryption_root ? d.encryption_root : null,
		keyFormat: text(d.key_format),
		algorithm: text(d.encryption_algorithm),
		keyLoaded: typeof d.key_loaded === 'boolean' ? d.key_loaded : null
	};
}

export function toAttachments(raw: unknown): DatasetDetail['attachments'] {
	if (!Array.isArray(raw)) return [];
	return raw
		.map((a) => {
			const o = (a ?? {}) as { type?: unknown; attachments?: unknown };
			const names = Array.isArray(o.attachments) ? o.attachments.map(String) : [];
			return { type: String(o.type ?? 'Something'), names };
		})
		.filter((a) => a.names.length > 0);
}

export function toDatasetDetail(facts: DatasetFacts): DatasetDetail {
	const d = (facts.raw ?? {}) as Record<string, unknown>;
	const name = String(d.name ?? d.id ?? '');
	const type = String(d.type ?? 'FILESYSTEM');
	const comments = prop((d.user_properties as Record<string, unknown> | undefined)?.comments);
	const settings: DatasetSettings = {
		comments: typeof comments?.value === 'string' ? comments.value : '',
		quota: bytes(d.quota),
		refquota: bytes(d.refquota),
		reservation: bytes(d.reservation),
		refreservation: bytes(d.refreservation),
		compression: 'INHERIT',
		atime: 'INHERIT',
		readonly: 'INHERIT',
		snapdir: 'INHERIT',
		recordsize: 'INHERIT',
		sync: 'INHERIT',
		copies: 'INHERIT',
		exec: 'INHERIT',
		quota_warning: 'INHERIT',
		quota_critical: 'INHERIT',
		refquota_warning: 'INHERIT',
		refquota_critical: 'INHERIT'
	};
	const effective: DatasetDetail['effective'] = {};
	const effectiveAlerts: DatasetDetail['effective_alerts'] = {};
	for (const key of ALERT_KEYS) readAlert(key, d.user_properties, settings, effectiveAlerts);
	for (const key of CHOICE_KEYS) {
		const p = prop(d[key]);
		const value = String(p?.value ?? '').toUpperCase();
		if (!value) continue;
		// DEFAULT is a value nobody set: on a child that is the same as inheriting (TrueNAS reports it so after an INHERIT).
		if ((p?.source === 'INHERITED' || p?.source === 'DEFAULT') && name.includes('/')) {
			settings[key] = 'INHERIT';
			effective[key] = { value, from: typeof p.source_info === 'string' ? p.source_info : null };
		} else {
			settings[key] = value;
		}
	}
	const attachments = toAttachments(facts.attachments);
	const mountpoint = prop(d.mountpoint) ? zfsText(d.mountpoint) : typeof d.mountpoint === 'string' ? d.mountpoint : null;
	return {
		name,
		type,
		mountpoint,
		used: bytes(d.used),
		available: bytes(d.available),
		encrypted: Boolean(d.encrypted),
		locked: Boolean(d.locked),
		encryption: toEncryption(d),
		origin: cloneOrigin(rawText(d.origin)),
		volume: type === 'VOLUME' ? { size: bytes(d.volsize), blockSize: bytes(d.volblocksize), sparse: bytes(d.refreservation) === null } : null,
		settings,
		effective,
		effective_alerts: effectiveAlerts,
		children: facts.children,
		snapshots: facts.snapshots,
		attachments,
		app_holds: [],
		edit_blocked: editBlocked(name, type, Boolean(d.locked)),
		delete_blocked: deleteBlocked(name, type, Boolean(d.locked), facts.children, facts.snapshots, attachments)
	};
}

/**
 * A quota alert level. TrueNAS keeps them as user properties: set on the dataset itself (LOCAL) the editor shows the number;
 * inherited (or never set) it shows INHERIT, and, when TrueNAS says where it comes from, what is in effect.
 */
function readAlert(key: AlertKey, userProps: unknown, settings: DatasetSettings, effective: DatasetDetail['effective_alerts']): void {
	const p = prop((userProps as Record<string, unknown> | undefined)?.[key]) as (Prop & { rawvalue?: unknown }) | null;
	const n = Number(p?.rawvalue ?? p?.value);
	if (!p || p.value === null || p.value === undefined || p.value === '' || !Number.isInteger(n) || n < 0 || n > 100) return;
	if (p.source === 'LOCAL') settings[key] = n;
	else if (p.source === 'INHERITED') effective[key] = { value: n, from: typeof p.source_info === 'string' ? p.source_info : null };
}

function zfsText(raw: unknown): string | null {
	const v = prop(raw)?.value;
	return typeof v === 'string' && v ? v : null;
}

export function editBlocked(name: string, type: string, locked: boolean): string | null {
	if (type !== 'FILESYSTEM') return 'Only filesystems can be changed here, not volumes.';
	if (isProtectedDataset(name)) return 'This is a system dataset; Remora leaves it alone.';
	if (locked) return 'This dataset is locked (encrypted); unlock it first.';
	return null;
}

export function deleteBlocked(name: string, type: string, locked: boolean, children: number, snapshots: number, attachments: DatasetDetail['attachments']): string | null {
	const edit = editBlocked(name, type, locked);
	if (edit) return edit;
	if (!name.includes('/')) return 'This is a pool, not a dataset. Remora never deletes a pool.';
	if (children > 0) return `It has ${children} dataset${children === 1 ? '' : 's'} below it. Delete those first.`;
	if (snapshots > 0) return `It has ${snapshots} snapshot${snapshots === 1 ? '' : 's'}. Delete those first (on the Snapshots page).`;
	if (attachments.length) {
		return `It is in use: ${attachments.map((a) => `${a.type.toLowerCase()} ${a.names.slice(0, 3).join(', ')}${a.names.length > 3 ? ` and ${a.names.length - 3} more` : ''}`).join('; ')}.`;
	}
	return null;
}

/** The stored text of a property. TrueNAS upper-cases `value` for some of them, which would change a dataset's name. */
function rawText(raw: unknown): string | null {
	const p = prop(raw) as { rawvalue?: unknown; parsed?: unknown } | null;
	for (const v of [p?.rawvalue, p?.parsed]) if (typeof v === 'string' && v) return v;
	return null;
}

/** The snapshot a dataset was cloned from; ZFS shows "-" or nothing for a dataset that is not a clone. */
function cloneOrigin(value: string | null): string | null {
	return value && value !== '-' && value.includes('@') ? value : null;
}
