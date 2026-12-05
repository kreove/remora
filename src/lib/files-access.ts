/**
 * Whether a dataset can be seen on the Files page, and what is missing when it can't.
 *
 * The Files page works on NFS mounts of file03's datasets inside the Remora pod, one mount per dataset
 * (an NFS export never includes the datasets below it). So a dataset needs two things: a read-only export
 * on file03 for the cluster nodes (Remora can make that), and a volume in the Deployment (a change in the
 * k8s repo, which Remora can only show, never make).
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
	/** What to add to the Deployment so the pod mounts it, when it doesn't yet. */
	snippet: string | null;
}

/** A Kubernetes volume name: lowercase letters, digits and dashes, at most 63 characters. */
export function volumeName(dataset: string): string {
	const slug = `nfs-${dataset}`
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 63)
		.replace(/-+$/, '');
	return slug;
}

/** The two blocks for the Deployment, in the style of the ones already there. `readOnly` for everything but scratch. */
export function volumeSnippet(dataset: string, server: string, readOnly = true): string {
	const name = volumeName(dataset);
	return [
		'# containers[0].volumeMounts',
		`- name: ${name}`,
		`  mountPath: /files/${dataset}`,
		...(readOnly ? ['  readOnly: true'] : []),
		'# volumes',
		`- name: ${name}`,
		'  nfs:',
		`    server: ${server}`,
		`    path: /mnt/${dataset}`,
		...(readOnly ? ['    readOnly: true'] : [])
	].join('\n');
}
