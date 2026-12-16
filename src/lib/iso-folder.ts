/**
 * The folder of installation images (.iso) a virtual machine's CD-ROM may be picked from (user's request 2026-12-17: "select an iso folder … and allow those
 * iso's to be mounted directly in the vms"). It is a folder on the TrueNAS server under /mnt (that is where a VM's CD-ROM image has to be), chosen per server
 * with the same folder picker as an iSCSI file extent, and kept in Remora's settings file. Remora lists the .iso files in it and one level of sub-folders.
 */
import { browsePathProblem } from './iscsi.ts';

export interface IsoFile {
	name: string;
	/** The full path on the server, always under the chosen folder. */
	path: string;
	/** Bytes; null when TrueNAS did not say. */
	size: number | null;
	/** The sub-folder it is in (empty for the folder itself). */
	folder: string;
}

export interface IsoList {
	/** The chosen folder, or null. */
	folder: string | null;
	/** False when this Remora has nowhere to keep the setting (REMORA_SETTINGS_FILE). */
	configured: boolean;
	isos: IsoFile[];
	/** More images than are shown. */
	truncated: boolean;
	/** Why the folder could not be read. */
	problem: string | null;
}

export const MAX_ISOS = 500;
export const MAX_ISO_SUBFOLDERS = 30;

/** Why a path cannot be the ISO folder (null: fine). Under /mnt, a real folder below a pool. */
export function isoFolderProblem(path: string): string | null {
	if (path === '/mnt') return 'Pick a folder inside a pool, not /mnt itself.';
	return browsePathProblem(path);
}

export const isIsoName = (name: string): boolean => /\.iso$/i.test(name) && !name.startsWith('.') && !name.includes('/') && !/[\u0000-\u001f\u007f]/.test(name);
