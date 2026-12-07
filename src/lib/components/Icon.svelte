<script lang="ts">
	import { ICON_PATHS } from '#lib/icons.ts';
	import type { IconName } from '#lib/nav.ts';

	interface Props {
		name: IconName;
		/** Pixels, square. */
		size?: number;
	}
	let { name, size = 18 }: Props = $props();
</script>

<!-- decorative: the label next to it says what it is -->
<svg class="icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
	{#each ICON_PATHS[name] as d, i (i)}
		<path {d} />
	{/each}
</svg>

<style>
	.icon {
		flex: none;
	}
</style>
