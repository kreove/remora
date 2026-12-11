/**
 * The folder picker of the file-extent form: the sub-folders of one folder under /mnt, for an admin who would otherwise have to know the path.
 * Read-only (`filesystem.listdir`, DIRECTORY entries only), never file names, never hidden, `ix-*` or system folders, never outside /mnt.
 */
import { browsePathProblem, hiddenFolder, MAX_BROWSE_FOLDERS, type BrowseFolder, type BrowseResponse } from '../iscsi.ts';

export const folderFilters = (): unknown[] => [['type', '=', 'DIRECTORY']];

/** One more than is shown, so a longer list can be told from one that just fits. */
export const folderOptions = () => ({ select: ['name', 'path', 'type', 'is_mountpoint'], order_by: ['name'], limit: MAX_BROWSE_FOLDERS + 1 });

export function toBrowse(path: string, rows: unknown): BrowseResponse {
	const folders: BrowseFolder[] = [];
	for (const r of Array.isArray(rows) ? rows : []) {
		if (!r || typeof r !== 'object') continue;
		const row = r as Record<string, unknown>;
		if (row.type !== 'DIRECTORY' || typeof row.name !== 'string' || !row.name || row.name.includes('/') || hiddenFolder(row.name)) continue;
		// build the path ourselves from the folder asked for: what TrueNAS echoes is not trusted to stay below it
		const child = `${path}/${row.name}`;
		if (browsePathProblem(child)) continue;
		folders.push({ name: row.name, path: child, dataset: row.is_mountpoint === true });
	}
	folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
	return { path, folders: folders.slice(0, MAX_BROWSE_FOLDERS), truncated: folders.length > MAX_BROWSE_FOLDERS };
}
