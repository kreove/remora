/**
 * Whether a dataset can be seen on the Files page, and what is missing when it can't.
 *
 * The Files page works on read-only NFS mounts of file03's two pools in the Remora pod. The NFS 4.2 client mounts
 * each child dataset by itself when it is first opened (a "mirror mount"), so a dataset only needs a read-only
 * export on file03 for the cluster nodes, which Remora can make. There is no volume per dataset any more.
 */

import type { WritableRule } from './writable.ts';

/** Whether the Files page may change this dataset (the writable list), and whether the mount and file server would let it. */
export interface WritableInfo {
	/** Remora has a settings file, so the list can be changed. */
	configured: boolean;
	/** Set when the settings file couldn't be used (nothing is writable then). */
	problem: string | null;
	/** The rule that makes this dataset writable, or null. */
	rule: WritableRule | null;
	/** True when the rule is on this dataset itself, false when it comes from a dataset above it. */
	direct: boolean;
	/** An access check as Remora's own user on the dataset's folder: null when it could not be made. */
	ready: { writable: boolean; reason: string | null } | null;
}

export interface FilesAccess {
	/** The Files page is set up on this Remora (REMORA_FILES_ROOT). When false nothing else matters. */
	configured: boolean;
	/** This server's datasets are mounted in the Remora pod at all (its folder is there). False for a server added later whose pools are not in the Deployment yet: exports can still be made, the Files page waits for the mounts. */
	folder: boolean;
	/** Why this dataset can't be offered to the Files page at all (system dataset, locked, no /mnt mountpoint...). */
	blocked: string | null;
	/** The pod has this dataset mounted: it shows up on the Files page. */
	mounted: boolean;
	/** The NFS share for exactly this dataset's path, if any. */
	export: { id: number; enabled: boolean; ro: boolean; hosts: string[] } | null;
	/** The hosts a new export would allow (REMORA_FILES_EXPORT_HOSTS); empty: Remora can't make one. */
	hosts: string[];
	/** The writable list as it applies to this dataset; null when the list is not set up on this Remora. */
	writable: WritableInfo | null;
}
