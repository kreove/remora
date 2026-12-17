<script lang="ts">
	import { untrack } from 'svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import { page } from '$app/state';
	import favicon from '#lib/assets/favicon.svg';
	import { capacityNotices, isDismissed, parseDismissed, type CapacityNotice, type Dismissed } from '#lib/capacity.ts';
	import { certificateNotice } from '#lib/certificate.ts';
	import { secretNotice } from '#lib/secret.ts';
	import CommandPalette from '#lib/components/CommandPalette.svelte';
	import ConnectionStatus from '#lib/components/ConnectionStatus.svelte';
	import ServerSwitcher from '#lib/components/ServerSwitcher.svelte';
	import { href } from '#lib/href.ts';
	import type { FleetResponse } from '#lib/fleet.ts';
	import { PRIMARY_ID, serverPath, splitServerPath } from '#lib/servers.ts';
	import Icon from '#lib/components/Icon.svelte';
	import JobTray from '#lib/components/JobTray.svelte';
	import { LiveStore, setLive } from '#lib/live.svelte.ts';
	import { buildNav, currentHref, NAV_COOKIE, openGroupFor, toggleGroup } from '#lib/nav.ts';
	import { setViewer } from '#lib/viewer.ts';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	// The store is created once from the first server snapshot; the event stream keeps it current.
	// svelte-ignore state_referenced_locally
	const live = new LiveStore(data.snapshot);
	setLive(live);
	// svelte-ignore state_referenced_locally
	setViewer(data.viewer);

	$effect(() => live.connect());

	// Which TrueNAS server this page is for (it is in the address: /s/<id>/…) and the address without that part.
	const serverId = $derived(data.serverId);
	const path = $derived(splitServerPath(page.url.pathname).path);
	const multi = $derived(data.servers.length > 1);

	// How all the servers are doing, kept fresh while there are several: it feeds the switcher and the notices about the other servers.
	// svelte-ignore state_referenced_locally
	let fleet = $state<FleetResponse>(data.fleet);
	$effect(() => {
		if (!multi) return;
		const refresh = async () => {
			try {
				const res = await fetch('/api/fleet');
				if (res.ok) fleet = (await res.json()) as FleetResponse;
			} catch {
				// the next round tries again
			}
		};
		const timer = setInterval(() => void refresh(), 30_000);
		return () => clearInterval(timer);
	});
	// A notice about another server stays closed in this browser until it gets worse (same rule as for pools).
	const FLEET_KEY = 'remora.fleet.dismissed';
	let fleetDismissed = $state<Dismissed>({});
	$effect(() => {
		try {
			fleetDismissed = parseDismissed(localStorage.getItem(FLEET_KEY));
		} catch {
			// storage blocked: the notices just can't be remembered as closed
		}
	});
	const otherNotes = $derived(
		fleet.servers
			.filter((s) => s.id !== serverId)
			.flatMap((s) => s.notes.map((n) => ({ ...n, server: s.name, closeKey: `${s.id}/${n.key}` })))
			.filter((n) => !isDismissed({ pool: n.closeKey, tone: n.tone }, fleetDismissed))
	);
	function closeOther(n: { closeKey: string; tone: 'warn' | 'bad' }): void {
		fleetDismissed = { ...fleetDismissed, [n.closeKey]: n.tone };
		try {
			localStorage.setItem(FLEET_KEY, JSON.stringify(fleetDismissed));
		} catch {
			// closed for this visit only
		}
	}

	// A link or navigation that names no server (a page that forgot, an old bookmark) would land on the primary server: keep the person on
	// the server they are looking at instead.
	beforeNavigate(({ to, cancel }) => {
		if (!to || serverId === PRIMARY_ID || to.url.origin !== location.origin) return;
		const target = splitServerPath(to.url.pathname);
		if (target.server !== null || target.path.startsWith('/auth/')) return;
		cancel();
		void goto(serverPath(serverId, target.path) + to.url.search + to.url.hash);
	});

	// The certificate notice depends on today's date: re-check hourly in a tab left open.
	let now = $state(Date.now());
	$effect(() => {
		const timer = setInterval(() => (now = Date.now()), 3_600_000);
		return () => clearInterval(timer);
	});
	const certNotice = $derived(certificateNotice(live.connection.certificate, now));
	const secretWarn = $derived(secretNotice(data.secretExpiresAt, now));
	// A closed pool warning stays closed in this browser, until that pool turns from amber to red.
	const DISMISS_KEY = 'remora.capacity.dismissed';
	let dismissed = $state<Dismissed>({});
	$effect(() => {
		try {
			dismissed = parseDismissed(localStorage.getItem(DISMISS_KEY));
		} catch {
			// storage blocked: the warning just can't be remembered as closed
		}
	});
	const capacity = $derived(capacityNotices(live.pools).filter((n) => !isDismissed(n, dismissed)));
	function dismiss(notice: CapacityNotice): void {
		dismissed = { ...dismissed, [notice.pool]: notice.tone };
		try {
			localStorage.setItem(DISMISS_KEY, JSON.stringify(dismissed));
		} catch {
			// closed for this visit only
		}
	}

	let paletteOpen = $state(false);
	const isMac = $derived(typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform));

	function onkeydown(e: KeyboardEvent) {
		if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
			e.preventDefault();
			paletteOpen = !paletteOpen;
		}
	}

	const groups = $derived(
		buildNav({
			filesEnabled: data.filesEnabled,
			isAdmin: !!data.viewer?.isAdmin,
			multiServer: multi,
			badges: {
				'/zfs': live.pools.filter((p) => p.status !== 'ONLINE' || p.healthy === false).length,
				'/snapshots': live.snapshotTasks.filter((t) => (t.state as { state?: unknown } | null)?.state === 'ERROR').length,
				'/apps': live.apps.filter((a) => a.upgrade_available).length,
				'/alerts': live.activeAlerts.length,
				'/jobs': live.activeJobs.length
			}
		})
	);

	const activeHref = $derived(currentHref(groups, path));

	// Which menu groups are closed is remembered in a cookie (so the server draws them closed from the start). Going to a page opens
	// the group it is in.
	// svelte-ignore state_referenced_locally
	let collapsed = $state<string[]>(openGroupFor(data.navCollapsed, buildNav({ filesEnabled: data.filesEnabled, isAdmin: !!data.viewer?.isAdmin, multiServer: data.servers.length > 1 }), splitServerPath(page.url.pathname).path));
	// no folding animation while the page is first drawn
	let navReady = $state(false);
	$effect(() => {
		navReady = true;
	});
	$effect(() => {
		const here = path;
		const list = untrack(() => groups);
		const next = openGroupFor(untrack(() => collapsed), list, here);
		if (next.length !== untrack(() => collapsed).length) {
			collapsed = next;
			remember();
		}
	});
	function remember(): void {
		document.cookie = `${NAV_COOKIE}=${encodeURIComponent(JSON.stringify(collapsed))}; Path=/; Max-Age=31536000; SameSite=Lax`;
	}
	function toggle(id: string): void {
		collapsed = toggleGroup(collapsed, id);
		remember();
	}
</script>

<svelte:head>
	<title>{live.system?.hostname ? `${live.system.hostname} · Remora` : 'Remora'}</title>
</svelte:head>

<svelte:window {onkeydown} />

<div class="app">
	<aside>
		<a class="brand" href={serverPath(serverId, '/')}>
			<img src={favicon} alt="" width="26" height="26" />
			<span>Remora</span>
		</a>
		<nav aria-label="Main">
			{#each groups as group (group.id)}
				{@const open = group.label === null || !collapsed.includes(group.id)}
				<div class="group" class:closed={!open}>
					{#if group.label !== null}
						<button type="button" class="head" aria-expanded={open} aria-controls="nav-{group.id}" onclick={() => toggle(group.id)}>
							<svg class="chev" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
							<span class="name">{group.label}</span>
							{#if !open && group.badge}<span class="count" title="{group.badge} needing a look in {group.label}">{group.badge}</span>{/if}
						</button>
					{/if}
					<div class="items" class:ready={navReady} id="nav-{group.id}">
						<div class="inner">
							{#each group.items as item (item.href)}
								<a href={serverPath(serverId, item.href)} aria-current={item.href === activeHref ? 'page' : undefined}>
									<Icon name={item.icon} />
									<span class="label">{item.label}</span>
									{#if item.badge}<span class="count">{item.badge}</span>{/if}
								</a>
							{/each}
						</div>
					</div>
				</div>
			{/each}
		</nav>
		<div class="spacer"></div>
		{#if data.viewer}
			<div class="viewer">
				<div class="who" title={data.viewer.username}>{data.viewer.name}</div>
				<div class="muted small">
					{#if data.viewer.isAdmin}Can make changes{:else if data.viewer.groupsOverage}Read-only (groups missing from sign-in){:else}Read-only{/if}
				</div>
				{#if data.signIn === 'oidc'}
					<form method="POST" action="/auth/logout"><button type="submit" class="link">Sign out</button></form>
				{/if}
			</div>
		{/if}
		<ConnectionStatus />
	</aside>

	<div class="main">
		<header>
			{#if multi}<ServerSwitcher servers={fleet.servers} current={serverId} {path} isAdmin={!!data.viewer?.isAdmin} />{/if}
			<button type="button" class="search" onclick={() => (paletteOpen = true)}>
				<span class="muted">Search or jump to…</span>
				<span><kbd>{isMac ? '⌘' : 'Ctrl'}</kbd> <kbd>K</kbd></span>
			</button>
			{#if live.system}
				<div class="sys muted">
					<span class="mono">{live.system.hostname}</span>
					<span>TrueNAS {live.system.version}</span>
				</div>
			{/if}
		</header>
		{#if certNotice}
			<div class="cert {certNotice.tone}" role="status">
				<strong>{certNotice.text}</strong>
				<span>{certNotice.advice}</span>
			</div>
		{/if}
		{#each capacity as notice (notice.pool)}
			<div class="cert closable {notice.tone}" role="status">
				<strong><a href={href(`/space#pool-${notice.pool}`)}>{notice.text}</a></strong>
				<span>{notice.advice}</span>
				<button type="button" class="close" aria-label="Close this warning for {notice.pool}" title="Close (it comes back if {notice.pool} turns red)" onclick={() => dismiss(notice)}>×</button>
			</div>
		{/each}
		{#if secretWarn}
			<div class="cert {secretWarn.tone}" role="status">
				<strong>{secretWarn.text}</strong>
				<span>{secretWarn.advice}</span>
			</div>
		{/if}
		{#each otherNotes.slice(0, 3) as n (n.closeKey)}
			<div class="cert closable {n.tone}" role="status">
				<strong><a href={n.href}>{n.server}: {n.text}</a></strong>
				<button type="button" class="close" aria-label="Close this notice about {n.server}" title="Close (it comes back if it gets worse)" onclick={() => closeOther(n)}>×</button>
			</div>
		{/each}
		{#if otherNotes.length > 3}
			<div class="cert warn" role="status"><strong><a href={serverPath(serverId, '/fleet')}>{otherNotes.length - 3} more notices about other servers →</a></strong></div>
		{/if}
		<main>
			{@render children()}
		</main>
	</div>
</div>

<CommandPalette bind:open={paletteOpen} />
<JobTray />

<style>
	.app {
		display: grid;
		grid-template-columns: 220px 1fr;
		min-height: 100vh;
	}
	aside {
		position: sticky;
		top: 0;
		height: 100vh;
		display: flex;
		flex-direction: column;
		gap: 1.25rem;
		padding: 1rem;
		border-right: 1px solid var(--border);
		background: var(--panel);
	}
	.brand {
		display: flex;
		align-items: center;
		gap: 0.55rem;
		font-weight: 700;
		font-size: 1.1rem;
		color: var(--text);
		text-decoration: none;
	}
	nav {
		display: grid;
		gap: 0.15rem;
		/* a short window scrolls the menu, not the whole sidebar */
		min-height: 0;
		overflow-y: auto;
		scrollbar-width: thin;
		margin: 0 -0.35rem;
		padding: 0 0.35rem;
	}
	.group + .group {
		margin-top: 0.4rem;
	}
	.head {
		all: unset;
		box-sizing: border-box;
		display: flex;
		align-items: center;
		gap: 0.3rem;
		width: 100%;
		padding: 0.3rem 0.4rem;
		border-radius: 6px;
		cursor: pointer;
		color: var(--muted);
		font-size: 0.72rem;
		font-weight: 700;
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}
	.head:hover {
		color: var(--text);
		background: var(--panel-2);
	}
	.head:focus-visible,
	nav a:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
	.chev {
		flex: none;
		transition: transform 0.15s ease;
		transform: rotate(90deg);
	}
	.closed .chev {
		transform: rotate(0deg);
	}
	.name {
		flex: 1;
	}
	/* The links of a closed group fold away (and leave the tab order: visibility hidden). */
	.items {
		display: grid;
		grid-template-rows: 1fr;
		visibility: visible;
	}
	.items.ready {
		transition:
			grid-template-rows 0.18s ease,
			visibility 0.18s;
	}
	.closed .items {
		grid-template-rows: 0fr;
		visibility: hidden;
	}
	.inner {
		display: grid;
		gap: 2px;
		overflow: hidden;
		min-height: 0;
	}
	nav a {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		padding: 0.42rem 0.6rem;
		border-radius: 6px;
		color: var(--text);
		text-decoration: none;
	}
	nav a :global(.icon) {
		color: var(--muted);
	}
	nav a:hover {
		background: var(--panel-2);
	}
	nav a:hover :global(.icon) {
		color: var(--text);
	}
	nav a[aria-current='page'] {
		background: var(--accent-soft);
		color: var(--accent);
		font-weight: 600;
	}
	nav a[aria-current='page'] :global(.icon) {
		color: var(--accent);
	}
	nav a .label {
		flex: 1;
	}
	@media (prefers-reduced-motion: reduce) {
		.items.ready,
		.chev {
			transition: none;
		}
	}
	.count {
		font-size: 0.72rem;
		font-weight: 700;
		min-width: 1.4rem;
		text-align: center;
		padding: 0 0.35rem;
		border-radius: 999px;
		background: var(--panel-2);
		color: var(--muted);
	}
	.spacer {
		flex: 1;
	}
	.viewer {
		display: grid;
		gap: 0.15rem;
		padding-bottom: 0.9rem;
		border-bottom: 1px solid var(--border);
		font-size: 0.85rem;
	}
	.who {
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.small {
		font-size: 0.75rem;
	}
	.link {
		all: unset;
		cursor: pointer;
		color: var(--accent);
		font-size: 0.8rem;
	}
	.link:hover {
		text-decoration: underline;
	}
	.main {
		min-width: 0;
		display: flex;
		flex-direction: column;
	}
	header {
		display: flex;
		align-items: center;
		gap: 1rem;
		padding: 0.75rem 1.5rem;
		border-bottom: 1px solid var(--border);
		background: var(--panel);
		position: sticky;
		top: 0;
		z-index: 10;
	}
	.search {
		all: unset;
		box-sizing: border-box;
		cursor: text;
		flex: 1;
		max-width: 560px;
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 0.45rem 0.7rem;
		border: 1px solid var(--border);
		border-radius: 6px;
		background: var(--bg);
	}
	.search:focus-visible {
		outline: 2px solid var(--accent);
	}
	.sys {
		margin-left: auto;
		display: flex;
		gap: 1rem;
		font-size: 0.85rem;
	}
	.cert {
		display: grid;
		gap: 0.15rem;
		padding: 0.6rem 1.5rem;
		font-size: 0.85rem;
		border-bottom: 1px solid var(--border);
	}
	.cert a {
		color: inherit;
		text-decoration: none;
	}
	.cert a:hover {
		text-decoration: underline;
	}
	.cert.closable {
		position: relative;
		padding-right: 3rem;
	}
	.close {
		position: absolute;
		top: 0.35rem;
		right: 1rem;
		font-size: 1.2rem;
		line-height: 1;
		padding: 0.15rem 0.45rem;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: inherit;
		cursor: pointer;
		opacity: 0.7;
	}
	.close:hover {
		opacity: 1;
		background: color-mix(in srgb, currentColor 12%, transparent);
	}
	.cert.warn {
		background: color-mix(in srgb, var(--warn) 14%, transparent);
	}
	.cert.bad {
		background: color-mix(in srgb, var(--bad) 14%, transparent);
	}
	main {
		padding: 1.5rem;
		flex: 1;
		min-width: 0;
	}
	@media (max-width: 760px) {
		.app {
			grid-template-columns: minmax(0, 1fr);
		}
		aside {
			position: static;
			height: auto;
			flex-direction: row;
			flex-wrap: wrap;
			align-items: center;
		}
		/* The links run in one row of their own that scrolls sideways, instead of widening the whole page. */
		nav {
			order: 3;
			flex: 0 0 100%;
			min-width: 0;
			grid-auto-flow: column;
			grid-auto-columns: max-content;
			overflow-x: auto;
			overflow-y: hidden;
			margin: 0;
			padding: 0 0 0.25rem;
		}
		/* No groups on a phone: every page in one row, with its icon. */
		.group,
		.items,
		.inner {
			display: contents;
		}
		.group + .group {
			margin-top: 0;
		}
		.head {
			display: none;
		}
		.closed .items {
			visibility: visible;
		}
		nav a {
			white-space: nowrap;
			gap: 0.45rem;
		}
		nav a .label {
			flex: none;
		}
		.viewer {
			padding-bottom: 0;
			border-bottom: none;
		}
		.spacer,
		.sys {
			display: none;
		}
	}
</style>
