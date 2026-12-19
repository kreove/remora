import { describe, expect, it } from 'vitest';
import { ICON_PATHS } from './icons.ts';
import { buildNav, currentHref, groupOfPath, isCurrent, openGroupFor, parseCollapsed, toggleGroup } from './nav.ts';

const ids = (g: ReturnType<typeof buildNav>) => g.map((x) => x.id);
const hrefs = (g: ReturnType<typeof buildNav>) => g.flatMap((x) => x.items.map((i) => i.href));

describe('buildNav', () => {
	it('groups the pages, with the front page on its own and without a header', () => {
		const g = buildNav({ filesEnabled: true, isAdmin: true, multiServer: true });
		expect(g.map((x) => [x.id, x.label])).toEqual([['main', null], ['storage', 'Storage'], ['sharing', 'Sharing'], ['health', 'Health'], ['server', 'Server'], ['admin', 'Admin']]);
		expect(g[0]!.items.map((i) => i.href)).toEqual(['/', '/fleet']);
		expect(g[1]!.items.map((i) => i.label)).toEqual(['Datasets', 'Space', 'ZFS', 'Snapshots', 'Replication', 'Cloud sync and rsync', 'Files']);
		expect(g[2]!.items.map((i) => i.label)).toEqual(['Shares', 'SMB and NFS settings', 'iSCSI', 'NVMe-oF', 'S3']);
	});

	it('shows every page exactly once', () => {
		const all = hrefs(buildNav({ filesEnabled: true, isAdmin: true, multiServer: true }));
		expect(new Set(all).size).toBe(all.length);
		expect(all).toHaveLength(28);
		expect(hrefs(buildNav({ filesEnabled: true, isAdmin: true }))).toHaveLength(27);
	});

	it('shows the page with all the servers only when there are several, and the Servers page to admins', () => {
		expect(hrefs(buildNav({ filesEnabled: true, isAdmin: true }))).not.toContain('/fleet');
		expect(hrefs(buildNav({ filesEnabled: true, isAdmin: false, multiServer: true }))).toContain('/fleet');
		expect(hrefs(buildNav({ filesEnabled: true, isAdmin: true }))).toContain('/servers');
		expect(hrefs(buildNav({ filesEnabled: true, isAdmin: false, multiServer: true }))).not.toContain('/servers');
	});

	it('leaves out Files without a files root, and the admin group for everyone else', () => {
		const g = buildNav({ filesEnabled: false, isAdmin: false });
		expect(hrefs(g)).not.toContain('/files');
		expect(ids(g)).not.toContain('admin');
		for (const p of ['/users', '/notifications', '/audit']) expect(hrefs(g)).not.toContain(p);
		expect(hrefs(buildNav({ filesEnabled: true, isAdmin: false }))).toContain('/files');
	});

	it('puts the badge counts on the pages and their sum on the group, and ignores nonsense counts', () => {
		const g = buildNav({ filesEnabled: true, isAdmin: true, badges: { '/alerts': 2, '/jobs': 1, '/zfs': 1, '/apps': -3, '/space': Number.NaN } });
		const health = g.find((x) => x.id === 'health')!;
		expect(health.items.map((i) => i.badge)).toEqual([0, 2, 1]);
		expect(health.badge).toBe(3);
		expect(g.find((x) => x.id === 'storage')!.badge).toBe(1);
		expect(g.find((x) => x.id === 'server')!.badge).toBe(0);
	});

	it('gives every page an icon that exists', () => {
		for (const g of buildNav({ filesEnabled: true, isAdmin: true })) for (const i of g.items) expect(ICON_PATHS[i.icon]?.length, i.href).toBeGreaterThan(0);
		for (const [name, paths] of Object.entries(ICON_PATHS)) for (const d of paths) expect(d, name).toMatch(/^M[-\d. ]/);
	});
});

describe('currentHref', () => {
	it('marks the most specific entry, so System settings does not light up System too', () => {
		const g = buildNav({ filesEnabled: true, isAdmin: true });
		expect(currentHref(g, '/system')).toBe('/system');
		expect(currentHref(g, '/system/settings')).toBe('/system/settings');
		expect(currentHref(g, '/apps/install')).toBe('/apps');
		expect(currentHref(g, '/nowhere')).toBeNull();
	});

	it('lists System settings in the Server group, after System', () => {
		const server = buildNav({ filesEnabled: true, isAdmin: false }).find((x) => x.id === 'server')!;
		expect(server.items.map((i) => i.href).slice(0, 3)).toEqual(['/system', '/system/settings', '/boot']);
	});
});

describe('isCurrent and groupOfPath', () => {
	it('matches whole path segments, and the front page only exactly', () => {
		expect(isCurrent('/', '/')).toBe(true);
		expect(isCurrent('/zfs', '/')).toBe(false);
		expect(isCurrent('/zfs', '/zfs')).toBe(true);
		expect(isCurrent('/apps/install', '/apps')).toBe(true);
		expect(isCurrent('/appsy', '/apps')).toBe(false);
		expect(isCurrent('/system', '/space')).toBe(false);
	});

	it('finds the group of a page, also for a page below one', () => {
		const g = buildNav({ filesEnabled: true, isAdmin: true });
		expect(groupOfPath(g, '/')).toBe('main');
		expect(groupOfPath(g, '/snapshots')).toBe('storage');
		expect(groupOfPath(g, '/iscsi')).toBe('sharing');
		expect(groupOfPath(g, '/s3')).toBe('sharing');
		expect(groupOfPath(g, '/apps/install')).toBe('server');
		expect(groupOfPath(g, '/audit')).toBe('admin');
		expect(groupOfPath(g, '/nowhere')).toBeNull();
	});
});

describe('closed groups', () => {
	const g = buildNav({ filesEnabled: true, isAdmin: true });
	it('reads what the browser stored and shrugs off junk', () => {
		expect(parseCollapsed('["storage","admin"]')).toEqual(['storage', 'admin']);
		expect(parseCollapsed(null)).toEqual([]);
		expect(parseCollapsed('not json')).toEqual([]);
		expect(parseCollapsed('{"a":1}')).toEqual([]);
		expect(parseCollapsed('["a",1,"","a",null]')).toEqual(['a']);
	});

	it('opens the group of the page you go to, and leaves the others closed', () => {
		expect(openGroupFor(['storage', 'server'], g, '/zfs')).toEqual(['server']);
		expect(openGroupFor(['storage', 'server'], g, '/')).toEqual(['storage', 'server']);
		expect(openGroupFor(['storage'], g, '/nowhere')).toEqual(['storage']);
	});

	it('toggles a group', () => {
		expect(toggleGroup([], 'storage')).toEqual(['storage']);
		expect(toggleGroup(['storage', 'admin'], 'storage')).toEqual(['admin']);
	});
});
