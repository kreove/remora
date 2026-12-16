/**
 * Making a dataset visible on the Files page: the read-only NFS export on file03 is all it takes (the pod mounts
 * child datasets by itself, see lib/files-access.ts), and the facts about what is missing when it isn't there.
 *
 * The export is always read-only, for the hosts in REMORA_FILES_EXPORT_HOSTS only (the cluster nodes), with
 * no user mapping. A dataset that already has a share for its exact path never gets a second one.
 * Writable access (like scratch has) is not offered from here.
 */
import { isProtectedDataset, type DatasetDetail } from '../datasets.ts';
import type { FilesAccess } from '../files-access.ts';
import { FILES_EXPORT_COMMENT } from '../shares-hide.ts';
import type { NfsShare } from '../live.ts';
import { createNfs, hosts as checkHosts, InputError } from './shares.ts';
import { isDatasetName } from './snapshots.ts';
import type { Actor, Writer } from './writer.ts';

export const EXPORT_COMMENT = FILES_EXPORT_COMMENT;

/** "10.2.110.221, 10.2.110.222" → the list; empty or unset → none. Throws on anything that is not a host. */
export function parseExportHosts(raw: string | undefined): string[] {
	const list = (raw ?? '')
		.split(/[\s,]+/)
		.map((h) => h.trim())
		.filter(Boolean);
	if (list.some((h) => h.includes('*'))) throw new InputError('REMORA_FILES_EXPORT_HOSTS must name the hosts; a wildcard would open the export to more than the cluster nodes.');
	return [...new Set(checkHosts(list))];
}

/** Why Remora can't offer this dataset to the Files page, or null. */
export function accessBlocked(detail: Pick<DatasetDetail, 'name' | 'type' | 'locked' | 'mountpoint'>): string | null {
	if (detail.type !== 'FILESYSTEM') return 'Only filesystems can be browsed, not volumes.';
	if (isProtectedDataset(detail.name)) return 'This is a system dataset; Remora leaves it alone.';
	if (detail.locked) return 'This dataset is locked (encrypted); unlock it first.';
	if (detail.mountpoint !== `/mnt/${detail.name}`) return `Its mountpoint is ${detail.mountpoint ?? 'none'}, not /mnt/${detail.name}, so Remora can't tell which path to export.`;
	return null;
}

/** The share for exactly this path (a trailing slash doesn't matter); an enabled one first. */
export function findExport(shares: Pick<NfsShare, 'id' | 'path' | 'enabled' | 'ro' | 'hosts'>[], mountpoint: string): FilesAccess['export'] {
	const same = shares.filter((s) => String(s.path ?? '').replace(/\/+$/, '') === mountpoint);
	const pick = same.find((s) => s.enabled) ?? same[0];
	if (!pick) return null;
	return { id: Number(pick.id), enabled: Boolean(pick.enabled), ro: Boolean(pick.ro), hosts: Array.isArray(pick.hosts) ? pick.hosts.map(String) : [] };
}

export function describeAccess(input: {
	detail: Pick<DatasetDetail, 'name' | 'type' | 'locked' | 'mountpoint'>;
	filesConfigured: boolean;
	/** This server's folder exists in the pod. */
	folder: boolean;
	mounted: boolean;
	shares: Parameters<typeof findExport>[0];
	hosts: string[];
}): FilesAccess {
	const blocked = accessBlocked(input.detail);
	const mountpoint = `/mnt/${input.detail.name}`;
	const existing = blocked ? null : findExport(input.shares, mountpoint);
	return {
		configured: input.filesConfigured,
		folder: input.folder,
		blocked,
		mounted: input.mounted,
		export: existing,
		hosts: input.hosts,
		writable: null
	};
}

/** One dataset's name, nothing else. */
export function parseExportRequest(raw: unknown): { name: string } {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const extra = Object.keys(body).filter((k) => k !== 'name');
	if (extra.length) throw new InputError(`Not accepted here: ${extra.join(', ')}.`);
	const name = typeof body.name === 'string' ? body.name.trim() : '';
	if (!isDatasetName(name) || name.includes(' ')) throw new InputError('Pick a dataset.');
	return { name };
}

/** A read-only NFS share on the dataset's own path for exactly these hosts. */
export function createReadOnlyExport(writer: Writer, actor: Actor, dataset: string, allowedHosts: string[]) {
	if (allowedHosts.length === 0) throw new InputError('No hosts are set for new exports (REMORA_FILES_EXPORT_HOSTS).');
	return createNfs(writer, actor, { path: `/mnt/${dataset}`, ro: true, enabled: true, hosts: allowedHosts, comment: EXPORT_COMMENT });
}

export const NOT_REACHABLE_NOTICE =
	"This is a dataset, but Remora can't see it as its own folder: it has no read-only export for the cluster nodes yet (the dataset editor's \"Files page\" section makes one), or it isn't mounted on the file server. What is shown here is only the empty folder it sits in.";

/**
 * A hint for an empty folder that is really a dataset Remora can't reach (no export). Mirror mounts make an unexported
 * dataset look like an empty folder instead of failing, so the page says why. Only asked for empty folders below a
 * pool: `isMount` and `isDataset` are looked at only then.
 */
export async function folderNotice(input: {
	path: string;
	entries: number;
	truncated: boolean;
	isMount: () => Promise<boolean | null>;
	isDataset: (name: string) => Promise<boolean>;
}): Promise<string | null> {
	const parts = input.path.split('/').filter(Boolean);
	if (parts.length < 2 || input.entries > 0 || input.truncated) return null;
	if ((await input.isMount()) !== false) return null;
	return (await input.isDataset(parts.join('/'))) ? NOT_REACHABLE_NOTICE : null;
}
