/**
 * Whether a dataset can be seen on the Files page, and what is missing when it can't.
 *
 * The Files page works on read-only NFS mounts of file03's two pools in the Remora pod. The NFS 4.2 client mounts
 * each child dataset by itself when it is first opened (a "mirror mount"), so a dataset only needs a read-only
 * export on file03 for the cluster nodes, which Remora can make. There is no volume per dataset any more.
 */

export interface FilesAccess {
	/** The Files page is set up on this Remora (REMORA_FILES_ROOT). When false nothing else matters. */
	configured: boolean;
	/** Why this dataset can't be offered to the Files page at all (system dataset, locked, no /mnt mountpoint...). */
	blocked: string | null;
	/** The pod has this dataset mounted: it shows up on the Files page. */
	mounted: boolean;
	/** The NFS share for exactly this dataset's path, if any. */
	export: { id: number; enabled: boolean; ro: boolean; hosts: string[] } | null;
	/** The hosts a new export would allow (REMORA_FILES_EXPORT_HOSTS); empty: Remora can't make one. */
	hosts: string[];
}
