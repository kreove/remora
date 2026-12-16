/**
 * Turns pool.snapshot.query results into the flat rows the browser gets. Only the selected
 * properties are passed on: TrueNAS adds the dataset's user properties to every snapshot,
 * and those can hold anything an admin or app wrote there.
 */
import { toEpochMs, zfsParsed } from '../format.ts';
import type { SnapshotRow } from '../live.ts';

function num(prop: unknown): number | null {
	const v = zfsParsed(prop);
	const n = typeof v === 'string' ? Number(v) : v;
	return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

/** A ZFS list property ("a/b,a/c", or "-" / empty for none) as names. */
function nameList(prop: unknown): string[] {
	const p = prop && typeof prop === 'object' ? (prop as { value?: unknown; rawvalue?: unknown; parsed?: unknown }) : null;
	// rawvalue first: TrueNAS upper-cases `value` for some properties
	const text = [p?.rawvalue, p?.parsed, p?.value, prop].find((v) => typeof v === 'string' && v !== '') as string | undefined;
	return (text ?? '')
		.split(',')
		.map((n) => n.trim())
		.filter((n) => n && n !== '-');
}

/** The hold tags of a snapshot: TrueNAS returns `{tag: count}` (only when asked with `extra.holds`). */
export function holdTags(raw: unknown): string[] {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
	return Object.entries(raw as Record<string, unknown>)
		.filter(([, n]) => typeof n !== 'number' || n > 0)
		.map(([tag]) => tag)
		.sort();
}

/**
 * ZFS's `creation` is epoch seconds. TrueNAS 25.10 sent it as {"$date": ms}; 27 sends the plain number of seconds (seen on
 * file03: 1797382800), which showed every snapshot as 20783 days old. A number this small is seconds.
 */
function creationMs(value: unknown): number | null {
	const n = toEpochMs(value);
	return n !== null && typeof value === 'number' && n < 1e11 ? n * 1000 : n;
}

export function toSnapshotRow(raw: unknown): SnapshotRow {
	const s = (raw ?? {}) as Record<string, unknown>;
	const props = (s.properties ?? {}) as Record<string, unknown>;
	const retention = (s.retention ?? null) as Record<string, unknown> | null;
	const name = String(s.name ?? '');
	const source = retention?.source;
	return {
		name,
		snapshotName: String(s.snapshot_name ?? name.split('@')[1] ?? ''),
		dataset: String(s.dataset ?? name.split('@')[0] ?? ''),
		created: creationMs(zfsParsed(props.creation)),
		used: num(props.used),
		referenced: num(props.referenced),
		expires: retention ? toEpochMs(retention.datetime) : null,
		expiresBy: source === 'periodic_snapshot_task' ? 'task' : source === 'property' ? 'property' : null,
		taskId: typeof retention?.periodic_snapshot_task_id === 'number' ? retention.periodic_snapshot_task_id : null,
		clones: nameList(props.clones),
		holds: holdTags(s.holds)
	};
}

/** Newest first. */
export function toSnapshotRows(raw: unknown): SnapshotRow[] {
	return (Array.isArray(raw) ? raw : []).map(toSnapshotRow).sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || b.name.localeCompare(a.name));
}

/** ZFS dataset names: pool/child/..., no snapshot (@) or bookmark (#) part. */
export function isDatasetName(name: string): boolean {
	return name.length > 0 && name.length <= 255 && /^[A-Za-z0-9][A-Za-z0-9_.:\- /]*$/.test(name) && !name.includes('//') && !name.endsWith('/');
}
