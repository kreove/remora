/** Command palette entries and matching. Phase 1 only navigates; actions come in phase 2. */

export interface Command {
	id: string;
	title: string;
	/** Shown dimmed on the right, e.g. "Page" or "Pool". */
	group: string;
	/** Extra words to match on. */
	keywords?: string;
	href: string;
	external?: boolean;
}

/**
 * Subsequence match with a score: higher for matches at word starts and for consecutive
 * characters, so "ds" ranks "Datasets" above "Disks".
 */
export function fuzzyScore(query: string, text: string): number | null {
	const q = query.toLowerCase().replace(/\s+/g, '');
	if (!q) return 0;
	const t = text.toLowerCase();
	let score = 0;
	let ti = 0;
	let streak = 0;
	for (const ch of q) {
		const found = t.indexOf(ch, ti);
		if (found === -1) return null;
		const wordStart = found === 0 || /[\s/._-]/.test(t[found - 1]!);
		streak = found === ti ? streak + 1 : 0;
		score += 1 + (wordStart ? 3 : 0) + streak * 2 - Math.min(found - ti, 5) * 0.2;
		ti = found + 1;
	}
	return score - t.length * 0.01;
}

export function rankCommands(query: string, commands: Command[], limit = 12): Command[] {
	if (!query.trim()) return commands.slice(0, limit);
	return commands
		.map((c) => {
			const title = fuzzyScore(query, c.title);
			const keywords = c.keywords ? fuzzyScore(query, c.keywords) : null;
			const best = Math.max(title ?? -Infinity, keywords === null ? -Infinity : keywords - 1);
			return { c, score: best };
		})
		.filter((r) => r.score > -Infinity)
		.sort((a, b) => b.score - a.score)
		.slice(0, limit)
		.map((r) => r.c);
}

export const PAGES: Command[] = [
	{ id: 'page:overview', title: 'Overview', group: 'Page', keywords: 'dashboard home health pools', href: '/' },
	{ id: 'page:datasets', title: 'Datasets', group: 'Page', keywords: 'zfs filesystems volumes storage', href: '/datasets' },
	{ id: 'page:space', title: 'Space', group: 'Page', keywords: 'capacity full usage growth forecast biggest datasets pool disk storage', href: '/space' },
	{ id: 'page:system', title: 'System', group: 'Page', keywords: 'services smb nfs ssh update version upgrade train running started boot', href: '/system' },
	{ id: 'page:directory', title: 'Directory services', group: 'Page', keywords: 'join domain active directory ad ldap ipa freeipa kerberos leave domain controller computer account', href: '/directory' },
	{ id: 'page:system-settings', title: 'System settings', group: 'Page', keywords: 'time zone timezone keyboard ntp time server clock web interface https port address allow list tls usage data directory login ds auth', href: '/system/settings' },
	{ id: 'page:network', title: 'Network', group: 'Page', keywords: 'interfaces ip address vlan link speed dns gateway certificates tls expiry', href: '/network' },
	{ id: 'page:zfs', title: 'ZFS', group: 'Page', keywords: 'pool status health scrub resilver vdev raidz mirror disks settings temperature', href: '/zfs' },
	{ id: 'page:monitoring', title: 'Monitoring', group: 'Page', keywords: 'reporting graphs charts history cpu memory ram network traffic disk io temperature load performance', href: '/monitoring' },
	{ id: 'page:shares', title: 'Shares', group: 'Page', keywords: 'smb nfs cifs exports', href: '/shares' },
	{ id: 'page:share-settings', title: 'SMB and NFS settings', group: 'Page', keywords: 'smb nfs cifs service settings workgroup netbios protocol encryption multichannel listen address bind mountd statd versions ports', href: '/shares/settings' },
	{ id: 'page:sync-tasks', title: 'Cloud sync and rsync', group: 'Page', keywords: 'cloudsync rsync backup copy s3 b2 backblaze dropbox google drive onedrive remote tasks', href: '/sync-tasks' },
	{ id: 'page:replication', title: 'Replication', group: 'Page', keywords: 'replicate backup copy send receive push pull ssh remote target zettarepl tasks', href: '/replication' },
	{ id: 'page:snapshots', title: 'Snapshots', group: 'Page', keywords: 'zfs snapshot tasks periodic retention backup', href: '/snapshots' },
	{ id: 'page:boot', title: 'Boot environments', group: 'Page', keywords: 'boot environment rollback update activate next boot clone keep', href: '/boot' },
	{ id: 'page:vms', title: 'Virtual machines', group: 'Page', keywords: 'vm kvm guest hypervisor cpu memory console display zvol nic', href: '/vms' },
	{ id: 'page:apps', title: 'Apps', group: 'Page', keywords: 'applications containers docker upgrades', href: '/apps' },
	{ id: 'page:alerts', title: 'Alerts', group: 'Page', keywords: 'warnings errors notifications', href: '/alerts' },
	{ id: 'page:jobs', title: 'Jobs', group: 'Page', keywords: 'tasks running progress', href: '/jobs' }
];
