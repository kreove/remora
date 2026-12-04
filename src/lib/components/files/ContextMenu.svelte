<script lang="ts">
	import { tick } from 'svelte';

	export interface MenuItem {
		label: string;
		hint?: string;
		onselect?: () => void;
		disabled?: boolean;
		danger?: boolean;
		separator?: boolean;
	}

	interface Props {
		x: number;
		y: number;
		items: MenuItem[];
		onclose: () => void;
	}
	let { x, y, items, onclose }: Props = $props();

	let menu: HTMLDivElement | undefined = $state();
	let left = $state(0);
	let top = $state(0);

	// Keep the menu on screen: flip it to the other side of the cursor near an edge.
	$effect(() => {
		left = x;
		top = y;
		void tick().then(() => {
			if (!menu) return;
			const r = menu.getBoundingClientRect();
			if (x + r.width > window.innerWidth - 4) left = Math.max(4, x - r.width);
			if (y + r.height > window.innerHeight - 4) top = Math.max(4, y - r.height);
			menu.focus();
		});
	});

	function pick(item: MenuItem) {
		if (item.disabled || item.separator) return;
		onclose();
		item.onselect?.();
	}
</script>

<svelte:window onblur={onclose} onresize={onclose} />

<div class="shield" role="presentation" onmousedown={onclose} oncontextmenu={(e) => (e.preventDefault(), onclose())}></div>
<div
	bind:this={menu}
	class="menu"
	role="menu"
	tabindex="-1"
	style:left="{left}px"
	style:top="{top}px"
	onkeydown={(e) => e.key === 'Escape' && (e.preventDefault(), onclose())}
>
	{#each items as item, i (i)}
		{#if item.separator}
			<div class="sep" role="separator"></div>
		{:else}
			<button type="button" role="menuitem" class:danger={item.danger} disabled={item.disabled} onclick={() => pick(item)}>
				<span>{item.label}</span>
				{#if item.hint}<span class="hint">{item.hint}</span>{/if}
			</button>
		{/if}
	{/each}
</div>

<style>
	.shield {
		position: fixed;
		inset: 0;
		z-index: 60;
	}
	.menu {
		position: fixed;
		z-index: 61;
		min-width: 200px;
		padding: 4px;
		background: var(--panel);
		border: 1px solid var(--border);
		border-radius: 8px;
		box-shadow: 0 10px 30px #0005;
		outline: none;
	}
	button {
		all: unset;
		box-sizing: border-box;
		display: flex;
		justify-content: space-between;
		gap: 2rem;
		width: 100%;
		padding: 0.35rem 0.7rem;
		border-radius: 5px;
		cursor: pointer;
		font-size: 0.88rem;
	}
	button:hover:not(:disabled),
	button:focus-visible {
		background: var(--accent-soft);
	}
	button:disabled {
		opacity: 0.45;
		cursor: default;
	}
	.danger {
		color: var(--bad);
	}
	.hint {
		color: var(--muted);
		font-size: 0.8rem;
	}
	.sep {
		height: 1px;
		margin: 4px 6px;
		background: var(--border);
	}
</style>
