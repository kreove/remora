<script lang="ts">
	import type { FleetServer } from '#lib/fleet.ts';
	import { pathAfterSwitch, serverLink, serverPath } from '#lib/servers.ts';

	interface Props {
		servers: readonly FleetServer[];
		/** The id of the server the page is for. */
		current: string;
		/** The page's address without the server prefix, to stay on the same section after switching. */
		path: string;
		isAdmin: boolean;
	}
	let { servers, current, path, isAdmin }: Props = $props();

	let open = $state(false);
	let root = $state<HTMLElement | null>(null);

	const here = $derived(servers.find((s) => s.id === current));
	const target = $derived(pathAfterSwitch(path));

	function tone(s: FleetServer): 'ok' | 'warn' | 'bad' {
		if (s.state !== 'ready' && s.state !== 'fixtures') return 'bad';
		if (s.notes.some((n) => n.tone === 'bad')) return 'bad';
		return s.notes.length ? 'warn' : 'ok';
	}

	function onwindowclick(e: MouseEvent) {
		if (open && root && !root.contains(e.target as Node)) open = false;
	}
	function onkeydown(e: KeyboardEvent) {
		if (open && e.key === 'Escape') {
			open = false;
			root?.querySelector<HTMLButtonElement>('button.current')?.focus();
		}
	}
</script>

<svelte:window onclick={onwindowclick} {onkeydown} />

<div class="switcher" bind:this={root}>
	<button type="button" class="current" aria-haspopup="true" aria-expanded={open} aria-controls="server-menu" onclick={() => (open = !open)} title="Switch server">
		<span class="dot {here ? tone(here) : ''}" aria-hidden="true"></span>
		<span class="name">{here?.name ?? current}</span>
		<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
	</button>
	{#if open}
		<div class="menu panel" id="server-menu" role="menu" aria-label="Servers">
			{#each servers as s (s.id)}
				<!-- a full page load: the page is rebuilt for the other server, nothing of this one carries over -->
				<a role="menuitem" class="item" class:active={s.id === current} href={serverLink(s.id, target)} data-sveltekit-reload aria-current={s.id === current ? 'true' : undefined}>
					<span class="dot {tone(s)}" aria-hidden="true"></span>
					<span class="what">
						<span class="name">{s.name}</span>
						<span class="muted small">{s.host}{s.state !== 'ready' && s.state !== 'fixtures' ? ` · ${s.state === 'backoff' || s.state === 'connecting' ? 'not connected' : s.state}` : ''}</span>
					</span>
					{#if s.notes.length}<span class="count" title="{s.notes.length} thing{s.notes.length === 1 ? '' : 's'} to look at">{s.notes.length}</span>{/if}
				</a>
			{/each}
			<div class="sep"></div>
			<a role="menuitem" class="item link" href={serverPath(current, '/fleet')} onclick={() => (open = false)}>All servers</a>
			{#if isAdmin}<a role="menuitem" class="item link" href={serverPath(current, '/servers')} onclick={() => (open = false)}>Manage servers…</a>{/if}
		</div>
	{/if}
</div>

<style>
	.switcher {
		position: relative;
	}
	.current {
		all: unset;
		box-sizing: border-box;
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0.4rem 0.7rem;
		border: 1px solid var(--border);
		border-radius: 6px;
		background: var(--bg);
		cursor: pointer;
		font-weight: 600;
		max-width: 16rem;
	}
	.current:hover {
		background: var(--panel-2);
	}
	.current:focus-visible,
	.item:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.dot {
		flex: none;
		width: 0.6rem;
		height: 0.6rem;
		border-radius: 50%;
		background: var(--muted);
	}
	.dot.ok {
		background: var(--ok, #2f9e44);
	}
	.dot.warn {
		background: var(--warn);
	}
	.dot.bad {
		background: var(--bad);
	}
	.menu {
		position: absolute;
		z-index: 30;
		top: calc(100% + 0.35rem);
		left: 0;
		min-width: 17rem;
		max-width: min(24rem, 90vw);
		padding: 0.3rem;
		display: grid;
		gap: 2px;
		box-shadow: 0 8px 24px rgb(0 0 0 / 0.25);
	}
	.item {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		padding: 0.45rem 0.6rem;
		border-radius: 6px;
		color: var(--text);
		text-decoration: none;
	}
	.item:hover {
		background: var(--panel-2);
	}
	.item.active {
		background: var(--accent-soft);
	}
	.item.link {
		color: var(--accent);
		font-size: 0.9rem;
	}
	.what {
		display: grid;
		min-width: 0;
		flex: 1;
	}
	.small {
		font-size: 0.78rem;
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
	.sep {
		height: 1px;
		margin: 0.2rem 0;
		background: var(--border);
	}
</style>
