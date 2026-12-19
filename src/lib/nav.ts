/**
 * The sidebar menu: which pages exist, how they are grouped and what each one's icon is. Pure, so it can be tested; the layout
 * (`routes/(app)/+layout.svelte`) feeds it what the viewer may see and the live counts for the badges.
 */

export type IconName =
	| 'overview'
	| 'fleet'
	| 'datasets'
	| 'space'
	| 'zfs'
	| 'shares'
	| 'iscsi'
	| 'nvmeof'
	| 's3'
	| 'snapshots'
	| 'replication'
	| 'synctasks'
	| 'files'
	| 'monitoring'
	| 'alerts'
	| 'jobs'
	| 'system'
	| 'settings'
	| 'directory'
	| 'boot'
	| 'network'
	| 'apps'
	| 'vms'
	| 'servers'
	| 'users'
	| 'notifications'
	| 'audit';

export interface NavEntry {
	href: string;
	label: string;
	icon: IconName;
	/** A count shown next to the label (things needing a look); 0 shows nothing. */
	badge: number;
}

export interface NavGroup {
	id: string;
	/** Null: no header, always open (the page everything starts from). */
	label: string | null;
	items: NavEntry[];
	/** What the items' badges add up to, shown on the header while the group is closed. */
	badge: number;
}

export interface NavContext {
	/** The Files page needs REMORA_FILES_ROOT. */
	filesEnabled: boolean;
	/** Users, Servers, Notifications and Audit are for admins. */
	isAdmin: boolean;
	/** More than one TrueNAS server is connected: then there is a page that shows all of them. */
	multiServer?: boolean;
	/** Badge counts by page address; a page not listed has none. */
	badges?: Readonly<Record<string, number>>;
}

interface Def {
	href: string;
	label: string;
	icon: IconName;
	needs?: 'files' | 'admin' | 'multi';
}

const GROUPS: ReadonlyArray<{ id: string; label: string | null; items: readonly Def[] }> = [
	{
		id: 'main',
		label: null,
		items: [
			{ href: '/', label: 'Overview', icon: 'overview' },
			{ href: '/fleet', label: 'All servers', icon: 'fleet', needs: 'multi' }
		]
	},
	{
		id: 'storage',
		label: 'Storage',
		items: [
			{ href: '/datasets', label: 'Datasets', icon: 'datasets' },
			{ href: '/space', label: 'Space', icon: 'space' },
			{ href: '/zfs', label: 'ZFS', icon: 'zfs' },
			{ href: '/snapshots', label: 'Snapshots', icon: 'snapshots' },
			{ href: '/replication', label: 'Replication', icon: 'replication' },
			{ href: '/sync-tasks', label: 'Cloud sync and rsync', icon: 'synctasks' },
			{ href: '/files', label: 'Files', icon: 'files', needs: 'files' }
		]
	},
	{
		id: 'sharing',
		label: 'Sharing',
		items: [
			{ href: '/shares', label: 'Shares', icon: 'shares' },
			{ href: '/shares/settings', label: 'SMB and NFS settings', icon: 'settings' },
			{ href: '/iscsi', label: 'iSCSI', icon: 'iscsi' },
			{ href: '/nvmeof', label: 'NVMe-oF', icon: 'nvmeof' },
			{ href: '/s3', label: 'S3', icon: 's3' }
		]
	},
	{
		id: 'health',
		label: 'Health',
		items: [
			{ href: '/monitoring', label: 'Monitoring', icon: 'monitoring' },
			{ href: '/alerts', label: 'Alerts', icon: 'alerts' },
			{ href: '/jobs', label: 'Jobs', icon: 'jobs' }
		]
	},
	{
		id: 'server',
		label: 'Server',
		items: [
			{ href: '/system', label: 'System', icon: 'system' },
			{ href: '/system/settings', label: 'System settings', icon: 'settings' },
			{ href: '/boot', label: 'Boot environments', icon: 'boot' },
			{ href: '/directory', label: 'Directory services', icon: 'directory' },
			{ href: '/network', label: 'Network', icon: 'network' },
			{ href: '/apps', label: 'Apps', icon: 'apps' },
			{ href: '/vms', label: 'Virtual machines', icon: 'vms' }
		]
	},
	{
		id: 'admin',
		label: 'Admin',
		items: [
			{ href: '/servers', label: 'Servers', icon: 'servers', needs: 'admin' },
			{ href: '/users', label: 'Users', icon: 'users', needs: 'admin' },
			{ href: '/notifications', label: 'Notifications', icon: 'notifications', needs: 'admin' },
			{ href: '/audit', label: 'Audit', icon: 'audit', needs: 'admin' }
		]
	}
];

/** A badge count: a whole number, 0 or more; anything else is nothing. */
const count = (n: number | undefined): number => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0);

/** The groups this viewer sees, without the pages they may not use and without groups that end up empty. */
export function buildNav(ctx: NavContext): NavGroup[] {
	const out: NavGroup[] = [];
	for (const g of GROUPS) {
		const items: NavEntry[] = g.items
			.filter((d) => (d.needs === 'files' ? ctx.filesEnabled : d.needs === 'admin' ? ctx.isAdmin : d.needs === 'multi' ? ctx.multiServer === true : true))
			.map((d) => ({ href: d.href, label: d.label, icon: d.icon, badge: count(ctx.badges?.[d.href]) }));
		if (items.length) out.push({ id: g.id, label: g.label, items, badge: items.reduce((n, i) => n + i.badge, 0) });
	}
	return out;
}

/** Whether `href` is the page (or a page below it) that `pathname` points at. The front page only matches exactly. */
export function isCurrent(pathname: string, href: string): boolean {
	return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}

/** The menu entry `pathname` belongs to: the one with the longest matching address, so `/system/settings` marks System settings and not System as well. Null when none matches. */
export function currentHref(groups: readonly NavGroup[], pathname: string): string | null {
	let best: string | null = null;
	for (const g of groups) for (const i of g.items) if (isCurrent(pathname, i.href) && (best === null || i.href.length > best.length)) best = i.href;
	return best;
}

/** The group that holds the page `pathname` points at, or null. */
export function groupOfPath(groups: readonly NavGroup[], pathname: string): string | null {
	return groups.find((g) => g.items.some((i) => isCurrent(pathname, i.href)))?.id ?? null;
}

/** The cookie that remembers which groups are closed. Not a secret: it holds group ids. */
export const NAV_COOKIE = 'remora_nav';

/** The closed groups as the browser stored them (a JSON list of group ids); anything else means none are closed. */
export function parseCollapsed(raw: string | null): string[] {
	try {
		const v: unknown = raw ? JSON.parse(raw) : [];
		return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 40))].slice(0, 20) : [];
	} catch {
		return [];
	}
}

/** The closed groups after going to `pathname`: the group that page is in opens (the others stay as they were). */
export function openGroupFor(collapsed: readonly string[], groups: readonly NavGroup[], pathname: string): string[] {
	const here = groupOfPath(groups, pathname);
	return here && collapsed.includes(here) ? collapsed.filter((id) => id !== here) : [...collapsed];
}

export function toggleGroup(collapsed: readonly string[], id: string): string[] {
	return collapsed.includes(id) ? collapsed.filter((x) => x !== id) : [...collapsed, id];
}
