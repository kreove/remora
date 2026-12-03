<script lang="ts">
	interface Props {
		/** Series to draw; null gaps are skipped. All series share one scale. */
		series: Array<{ values: Array<number | null>; color: string; label?: string }>;
		height?: number;
	}

	let { series, height = 40 }: Props = $props();

	const WIDTH = 200;

	const paths = $derived.by(() => {
		const all = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
		const max = Math.max(1, ...all);
		return series.map((s) => {
			const n = Math.max(1, s.values.length - 1);
			let d = '';
			let pen = false;
			s.values.forEach((v, i) => {
				if (v === null) {
					pen = false;
					return;
				}
				const x = (i / n) * WIDTH;
				const y = height - 2 - (v / max) * (height - 4);
				d += `${pen ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
				pen = true;
			});
			return { d, color: s.color, label: s.label };
		});
	});
</script>

<svg viewBox="0 0 {WIDTH} {height}" preserveAspectRatio="none" style:height="{height}px" aria-hidden="true">
	{#each paths as p (p.label ?? p.color)}
		<path d={p.d} stroke={p.color} fill="none" stroke-width="1.5" vector-effect="non-scaling-stroke" />
	{/each}
</svg>

<style>
	svg {
		width: 100%;
		display: block;
	}
</style>
