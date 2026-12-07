<script lang="ts">
	import { href } from '#lib/href.ts';
	import { goto } from '$app/navigation';
	import { tick } from 'svelte';
	import { getLive } from '#lib/live.svelte.ts';
	import { PAGES, rankCommands, type Command } from '#lib/palette.ts';
	import { getViewer } from '#lib/viewer.ts';

	interface Props {
		open: boolean;
	}

	let { open = $bindable() }: Props = $props();

	const live = getLive();
	const viewer = getViewer();
	let query = $state('');
	let selected = $state(0);
	let input: HTMLInputElement | undefined = $state();

	const commands = $derived.by((): Command[] => {
		const list = [...PAGES];
		for (const pool of live.pools) {
			list.push({
				id: `pool:${pool.name}`,
				title: `Pool ${pool.name}`,
				group: 'Pool',
				keywords: `${pool.status} storage usage`,
				href: `/#pool-${encodeURIComponent(String(pool.name))}`
			});
		}
		for (const app of live.apps) {
			list.push({
				id: `app:${app.name}`,
				title: `App ${app.name}`,
				group: 'App',
				keywords: `${String(app.state)} ${app.upgrade_available ? 'upgrade' : ''}`,
				href: `/apps#app-${encodeURIComponent(String(app.name))}`
			});
		}
		for (const task of live.snapshotTasks) {
			list.push({
				id: `snapshots:${task.id}`,
				title: `Snapshots of ${task.dataset}`,
				group: 'Snapshots',
				keywords: 'zfs snapshot periodic task',
				href: `/snapshots?dataset=${encodeURIComponent(String(task.dataset))}`
			});
			if (viewer?.isAdmin && live.connection.writes.enabled) {
				list.push({
					id: `snapshot-now:${task.id}`,
					title: `Take a snapshot of ${task.dataset}`,
					group: 'Action',
					keywords: 'snapshot now create manual',
					href: `/snapshots?dataset=${encodeURIComponent(String(task.dataset))}&new=1`
				});
			}
		}
		for (const share of live.smbShares) {
			list.push({
				id: `smb:${share.id}`,
				title: `SMB share ${share.name}`,
				group: 'Share',
				keywords: String(share.path),
				href: `/shares?type=smb&q=${encodeURIComponent(String(share.name))}`
			});
		}
		const host = live.connection.state === 'ready' ? live.connection.host : null;
		if (host) {
			list.push({
				id: 'external:truenas',
				title: 'Open the TrueNAS web UI',
				group: 'External',
				keywords: 'official ui truenas settings',
				href: `https://${host}/ui/`,
				external: true
			});
		}
		return list;
	});

	const results = $derived.by(() => {
		const ranked = rankCommands(query, commands);
		const q = query.trim();
		if (q) {
			ranked.push({
				id: 'search:datasets',
				title: `Search datasets for “${q}”`,
				group: 'Search',
				href: `/datasets?q=${encodeURIComponent(q)}`
			});
		}
		return ranked;
	});

	$effect(() => {
		if (open) {
			query = '';
			selected = 0;
			void tick().then(() => input?.focus());
		}
	});

	$effect(() => {
		// Keep the selection in range as results change.
		if (selected >= results.length) selected = Math.max(0, results.length - 1);
	});

	function run(cmd: Command | undefined) {
		if (!cmd) return;
		open = false;
		if (cmd.external) window.open(cmd.href, '_blank', 'noopener');
		else void goto(href(cmd.href));
	}

	function onkeydown(e: KeyboardEvent) {
		if (e.key === 'ArrowDown') {
			selected = (selected + 1) % Math.max(1, results.length);
			e.preventDefault();
		} else if (e.key === 'ArrowUp') {
			selected = (selected - 1 + results.length) % Math.max(1, results.length);
			e.preventDefault();
		} else if (e.key === 'Enter') {
			run(results[selected]);
			e.preventDefault();
		} else if (e.key === 'Escape') {
			open = false;
			e.preventDefault();
		}
	}
</script>

{#if open}
	<div class="backdrop" role="presentation" onclick={() => (open = false)}></div>
	<div class="palette" role="dialog" aria-modal="true" aria-label="Command palette">
		<input
			bind:this={input}
			bind:value={query}
			{onkeydown}
			type="text"
			placeholder="Go to a page, pool or dataset…"
			aria-label="Search commands"
			aria-controls="palette-results"
			aria-activedescendant={results[selected] ? `cmd-${selected}` : undefined}
			autocomplete="off"
			spellcheck="false"
		/>
		<ul id="palette-results" role="listbox">
			{#each results as cmd, i (cmd.id)}
				<li
					id="cmd-{i}"
					role="option"
					aria-selected={i === selected}
					class:selected={i === selected}
					onmousemove={() => (selected = i)}
					onclick={() => run(cmd)}
					onkeydown={() => {}}
				>
					<span>{cmd.title}</span>
					<span class="muted group">{cmd.group}{cmd.external ? ' ↗' : ''}</span>
				</li>
			{:else}
				<li class="muted none">No matches</li>
			{/each}
		</ul>
		<div class="hint muted">
			<span><kbd>↑</kbd><kbd>↓</kbd> move</span>
			<span><kbd>Enter</kbd> open</span>
			<span><kbd>Esc</kbd> close</span>
		</div>
	</div>
{/if}

<style>
	.backdrop {
		position: fixed;
		inset: 0;
		background: #0006;
		z-index: 40;
	}
	.palette {
		position: fixed;
		top: 12vh;
		left: 50%;
		transform: translateX(-50%);
		width: min(560px, calc(100vw - 2rem));
		background: var(--panel);
		border: 1px solid var(--border);
		border-radius: 10px;
		box-shadow: 0 20px 50px #0005;
		z-index: 41;
		overflow: hidden;
	}
	input {
		width: 100%;
		border: none;
		border-bottom: 1px solid var(--border);
		border-radius: 0;
		padding: 0.9rem 1rem;
		font-size: 1rem;
		box-shadow: none !important;
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0.35rem;
		max-height: 50vh;
		overflow: auto;
	}
	li {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
		padding: 0.5rem 0.7rem;
		border-radius: 6px;
		cursor: pointer;
	}
	li.selected {
		background: var(--accent-soft);
	}
	.group {
		font-size: 0.8rem;
	}
	.none {
		cursor: default;
	}
	.hint {
		display: flex;
		gap: 1rem;
		padding: 0.5rem 1rem;
		border-top: 1px solid var(--border);
		font-size: 0.75rem;
	}
</style>
