<script lang="ts">
	import type { FileKind } from '#lib/files.ts';

	interface Props {
		kind: FileKind | 'drive';
		size?: number;
	}
	let { kind, size = 18 }: Props = $props();
</script>

<svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" class={kind}>
	{#if kind === 'dir'}
		<path d="M2 6.5A1.5 1.5 0 0 1 3.5 5H9l2 2.2h9.5A1.5 1.5 0 0 1 22 8.7V18a1.5 1.5 0 0 1-1.5 1.5h-17A1.5 1.5 0 0 1 2 18z" />
	{:else if kind === 'drive'}
		<rect x="2.5" y="8" width="19" height="9" rx="2" />
		<circle cx="17.5" cy="12.5" r="1.2" class="dot" />
		<rect x="5" y="11.8" width="7" height="1.4" rx="0.7" class="dot" />
	{:else if kind === 'link'}
		<path d="M6 2.5h8l4 4V21.5H6z" />
		<path d="M9.5 15.5 15 10m0 0h-3.5M15 10v3.5" class="stroke" />
	{:else}
		<path d="M6 2.5h8l4 4V21.5H6z" />
		<path d="M14 2.5v4h4" class="fold" />
	{/if}
</svg>

<style>
	svg {
		flex: none;
	}
	.dir path {
		fill: #e8b04b;
	}
	.drive rect {
		fill: var(--muted);
	}
	.drive .dot {
		fill: var(--panel);
	}
	.file path:first-child,
	.link path:first-child,
	.other path:first-child {
		fill: var(--panel-2);
		stroke: var(--muted);
		stroke-width: 1.2;
	}
	.fold {
		fill: none;
		stroke: var(--muted);
		stroke-width: 1.2;
	}
	.stroke {
		fill: none;
		stroke: var(--accent);
		stroke-width: 1.6;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
</style>
