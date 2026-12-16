/**
 * Listing the .iso files of the chosen folder: read-only `filesystem.listdir` (FILE entries of the folder, and the DIRECTORY entries so one level of sub-folders
 * can be looked into). Only names, paths and sizes are read; every path is built here from the folder asked for, never taken from what TrueNAS echoes.
 */
import { hiddenFolder } from '../iscsi.ts';
import { isIsoName, MAX_ISOS, MAX_ISO_SUBFOLDERS, type IsoFile } from '../iso-folder.ts';

export const isoOptions = () => ({ select: ['name', 'type', 'size'], order_by: ['name'], limit: 2000 });

export interface IsoRead {
	files: IsoFile[];
	folders: string[];
}

/** The images and the sub-folders of one listing. `folder` is the path asked for, `label` the sub-folder's name ('' for the chosen folder itself). */
export function toIsoRead(folder: string, label: string, rows: unknown): IsoRead {
	const files: IsoFile[] = [];
	const folders: string[] = [];
	for (const r of Array.isArray(rows) ? rows : []) {
		if (!r || typeof r !== 'object') continue;
		const row = r as Record<string, unknown>;
		if (typeof row.name !== 'string' || !row.name || row.name.includes('/')) continue;
		if (row.type === 'FILE' && isIsoName(row.name)) files.push({ name: row.name, path: `${folder}/${row.name}`, size: typeof row.size === 'number' ? row.size : null, folder: label });
		else if (row.type === 'DIRECTORY' && !hiddenFolder(row.name)) folders.push(row.name);
	}
	return { files, folders };
}

/** The chosen folder first, then each sub-folder (at most MAX_ISO_SUBFOLDERS), sorted, capped at MAX_ISOS. */
export function joinIsos(parts: IsoFile[][]): { isos: IsoFile[]; truncated: boolean } {
	const all = parts.flat().sort((a, b) => (a.folder === b.folder ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.folder === '' ? -1 : b.folder === '' ? 1 : a.folder.localeCompare(b.folder, undefined, { numeric: true })));
	return { isos: all.slice(0, MAX_ISOS), truncated: all.length > MAX_ISOS };
}

export const subfolderLimit = MAX_ISO_SUBFOLDERS;
