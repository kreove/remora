<script lang="ts">
	import { page } from '$app/state';
	import favicon from '#lib/assets/favicon.svg';
	import { capacityNotices, isDismissed, parseDismissed, type CapacityNotice, type Dismissed } from '#lib/capacity.ts';
	import { certificateNotice } from '#lib/certificate.ts';
	import { secretNotice } from '#lib/secret.ts';
	import CommandPalette from '#lib/components/CommandPalette.svelte';
	import ConnectionStatus from '#lib/components/ConnectionStatus.svelte';
	import JobTray from '#lib/components/JobTray.svelte';
	import { LiveStore, setLive } from '#lib/live.svelte.ts';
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

	const nav = $derived([
		{ href: '/', label: 'Overview', badge: 0 },
		{ href: '/datasets', label: 'Datasets', badge: 0 },
		{ href: '/space', label: 'Space', badge: 0 },
		{ href: '/zfs', label: 'ZFS', badge: live.pools.filter((p) => p.status !== 'ONLINE' || p.healthy === false).length },
		{ href: '/monitoring', label: 'Monitoring', badge: 0 },
		{ href: '/shares', label: 'Shares', badge: 0 },
		{ href: '/system', label: 'System', badge: 0 },
		{ href: '/network', label: 'Network', badge: 0 },
		...(data.filesEnabled ? [{ href: '/files', label: 'Files', badge: 0 }] : []),
		{ href: '/snapshots', label: 'Snapshots', badge: live.snapshotTasks.filter((t) => (t.state as { state?: unknown } | null)?.state === 'ERROR').length },
		{ href: '/apps', label: 'Apps', badge: live.apps.filter((a) => a.upgrade_available).length },
		{ href: '/alerts', label: 'Alerts', badge: live.activeAlerts.length },
		{ href: '/jobs', label: 'Jobs', badge: live.activeJobs.length },
		...(data.viewer?.isAdmin ? [{ href: '/users', label: 'Users', badge: 0 }, { href: '/notifications', label: 'Notifications', badge: 0 }, { href: '/audit', label: 'Audit', badge: 0 }] : [])
	]);

	function isCurrent(href: string): boolean {
		return href === '/' ? page.url.pathname === '/' : page.url.pathname.startsWith(href);
	}
</script>

<svelte:head>
	<title>{live.system?.hostname ? `${live.system.hostname} · Remora` : 'Remora'}</title>
</svelte:head>

<svelte:window {onkeydown} />

<div class="app">
	<aside>
		<a class="brand" href="/">
			<img src={favicon} alt="" width="26" height="26" />
			<span>Remora</span>
		</a>
		<nav>
			{#each nav as item (item.href)}
				<a href={item.href} aria-current={isCurrent(item.href) ? 'page' : undefined}>
					<span>{item.label}</span>
					{#if item.badge}<span class="count">{item.badge}</span>{/if}
				</a>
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
				<strong><a href="/space#pool-{notice.pool}">{notice.text}</a></strong>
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
		gap: 2px;
	}
	nav a {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 0.45rem 0.6rem;
		border-radius: 6px;
		color: var(--text);
		text-decoration: none;
	}
	nav a:hover {
		background: var(--panel-2);
	}
	nav a[aria-current='page'] {
		background: var(--accent-soft);
		color: var(--accent);
		font-weight: 600;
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
			padding-bottom: 0.25rem;
		}
		nav a {
			white-space: nowrap;
			gap: 0.5rem;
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
