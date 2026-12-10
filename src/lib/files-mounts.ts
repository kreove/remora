/**
 * What the Remora pod needs so the Files page can work on another server: its pools mounted over NFS as volumes of the deployment. The pod
 * can't mount NFS by itself, so this is written out for the person to put into the Deployment (the k8s repo), like the first server's.
 */

export interface MountHelp {
	serverId: string;
	/** The server's host, as saved (the NFS volumes need an address the cluster nodes can reach). */
	host: string;
	/** The folder the pools go under in the pod, `/files-<id>`. */
	root: string;
	pools: readonly string[];
}

/** A Kubernetes volume name: lower case letters, digits and dashes, at most 63 characters. */
export function volumeName(serverId: string, pool: string): string {
	const slug = `files-${serverId}-${pool}`
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
	return slug.slice(0, 63).replace(/-+$/, '');
}

/** The `volumes` and `volumeMounts` entries for a server's pools, as YAML to paste into the Deployment. */
export function mountSnippet(help: MountHelp): string {
	const pools = [...help.pools].sort();
	if (!pools.length) return '# (this server reports no pools yet)';
	const volumes = pools.map((p) => `        - name: ${volumeName(help.serverId, p)}\n          nfs:\n            server: ${help.host}\n            path: /mnt/${p}`).join('\n');
	const mounts = pools.map((p) => `            - name: ${volumeName(help.serverId, p)}\n              mountPath: ${help.root.replace(/\/+$/, '')}/${p}`).join('\n');
	return `# under the pod's \`volumes:\`\n${volumes}\n\n# under the remora container's \`volumeMounts:\`\n${mounts}`;
}
