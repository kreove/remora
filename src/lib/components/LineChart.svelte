<script lang="ts">
	/**
	 * A time-series line chart in plain SVG: 2px lines, hairline grid, a crosshair with one tooltip that lists every series at that
	 * time (pointer or arrow keys), a legend for two or more series and a table view of the same numbers. Series colours are the
	 * validated categorical order, assigned by `slot` so toggling a series never repaints the others.
	 */
	import type { Snippet } from 'svelte';
	import { formatValue, niceBinaryTicks, niceTicks, pointLabel, tickLabel, timeTicks, type Range, type ReportSeries, type ReportStat, type ReportUnit } from '#lib/reporting.ts';

	interface Props {
		title: string;
		subtitle?: string;
		times: number[];
		series: Array<ReportSeries & { slot?: number; color?: string }>;
		stats?: ReportStat[];
		unit: ReportUnit;
		range: Range;
		height?: number;
		/** Start the axis at zero (not for temperatures). */
		zeroBased?: boolean;
		/** Always at least this high (so a quiet 2% CPU is not stretched to fill the chart). */
		minTop?: number;
		/** Hold the previous picture dimmed while new data loads. */
		dim?: boolean;
		controls?: Snippet;
	}

	let { title, subtitle, times, series, stats = [], unit, range, height = 190, zeroBased = true, minTop = 0, dim = false, controls }: Props = $props();

	const LEFT = 58;
	const RIGHT = 14;
	const TOP = 10;
	const BOTTOM = 24;

	let width = $state(640);
	let hover = $state<number | null>(null);
	const id = $props.id();

	const n = $derived(times.length);
	const plotW = $derived(Math.max(10, width - LEFT - RIGHT));
	const plotH = $derived(height - TOP - BOTTOM);

	const domain = $derived.by(() => {
		const all = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
		if (!all.length) return { lo: 0, hi: 1, ticks: [0, 1] };
		let lo = Math.min(...all);
		let hi = Math.max(...all, minTop);
		if (zeroBased) lo = Math.min(0, lo);
		else {
			const pad = Math.max(1, (hi - lo) * 0.15);
			lo -= pad;
			hi += pad;
		}
		if (hi === lo) hi = lo + 1;
		const binary = unit === 'bytes' || unit === 'bytesPerSec';
		const ticks = (binary ? niceBinaryTicks : niceTicks)(lo, hi * (zeroBased ? 1.08 : 1), 4);
		return { lo: zeroBased ? 0 : Math.min(lo, ticks[0] ?? lo), hi: Math.max(hi, ticks.at(-1) ?? hi), ticks };
	});

	const x = (i: number) => LEFT + (n > 1 ? (i / (n - 1)) * plotW : plotW / 2);
	const y = (v: number) => TOP + plotH - ((v - domain.lo) / (domain.hi - domain.lo)) * plotH;

	function path(values: Array<number | null>): string {
		let d = '';
		let pen = false;
		values.forEach((v, i) => {
			if (v === null) {
				pen = false;
				return;
			}
			d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
			pen = true;
		});
		return d;
	}

	/** The wash under a lone line: each unbroken stretch closed down to the baseline. */
	function area(values: Array<number | null>): string {
		const base = y(Math.max(domain.lo, 0));
		let d = '';
		let start = -1;
		const close = (end: number) => {
			if (start >= 0 && end > start) d += `M${x(start).toFixed(1)},${base}${values.slice(start, end + 1).map((v, k) => `L${x(start + k).toFixed(1)},${y(v ?? 0).toFixed(1)}`).join('')}L${x(end).toFixed(1)},${base}Z`;
			start = -1;
		};
		values.forEach((v, i) => {
			if (v === null) close(i - 1);
			else if (start < 0) start = i;
		});
		close(values.length - 1);
		return d;
	}

	const xTicks = $derived(n > 1 ? timeTicks(times[0]!, times[n - 1]!, Math.max(2, Math.floor(plotW / 90))) : []);
	const xOf = (t: number) => LEFT + ((t - times[0]!) / (times[n - 1]! - times[0]!)) * plotW;
	const hasData = $derived(n > 1 && series.some((s) => s.values.some((v) => v !== null)));

	function colorOf(s: { slot?: number; color?: string }, i: number): string {
		if (s.color) return s.color;
		return `var(--series-${((s.slot ?? i) % 8) + 1})`;
	}

	function setFromPointer(e: PointerEvent) {
		// currentTarget is the hit rectangle, which already starts at the plot's left edge: measure from it, not from the svg
		const box = (e.currentTarget as SVGElement).getBoundingClientRect();
		const frac = box.width > 0 ? (e.clientX - box.left) / box.width : 0;
		hover = Math.max(0, Math.min(n - 1, Math.round(frac * (n - 1))));
	}

	function onkeydown(e: KeyboardEvent) {
		if (!hasData) return;
		if (e.key === 'ArrowLeft') hover = Math.max(0, (hover ?? n) - 1);
		else if (e.key === 'ArrowRight') hover = Math.min(n - 1, (hover ?? -1) + 1);
		else if (e.key === 'Home') hover = 0;
		else if (e.key === 'End') hover = n - 1;
		else if (e.key === 'Escape') hover = null;
		else return;
		e.preventDefault();
	}

	const tipLeft = $derived(hover !== null && x(hover) > LEFT + plotW * 0.6);
	const summary = $derived(`${title}: ${series.map((s) => s.label).join(', ')}`);
</script>

<figure class="chart" class:dim>
	<figcaption>
		<div class="titles">
			<h3>{title}</h3>
			{#if subtitle}<span class="muted small">{subtitle}</span>{/if}
		</div>
		{#if controls}<div class="controls">{@render controls()}</div>{/if}
	</figcaption>

	{#if series.length > 1}
		<ul class="legend" aria-label="Series">
			{#each series as s, i (s.key)}
				<li><span class="key" style:background={colorOf(s, i)}></span>{s.label}</li>
			{/each}
		</ul>
	{/if}

	<div class="plot" bind:clientWidth={width} style:height="{height}px">
		{#if hasData}
			<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
			<div class="focus" tabindex="0" role="application" aria-label="{summary}. Use the arrow keys to read values." {onkeydown} onblur={() => (hover = null)} onfocus={() => (hover ??= n - 1)}>
				<svg {width} {height} role="img" aria-labelledby="{id}-t">
					<title id="{id}-t">{summary}</title>
					{#each domain.ticks as t (t)}
						<line class="grid" x1={LEFT} x2={LEFT + plotW} y1={y(t)} y2={y(t)} />
						<text class="axis" x={LEFT - 8} y={y(t)} text-anchor="end" dominant-baseline="middle">{formatValue(t, unit)}</text>
					{/each}
					{#each xTicks as t (t)}
						<text class="axis" x={xOf(t)} y={height - 6} text-anchor="middle">{tickLabel(t, range)}</text>
					{/each}
					{#if series.length === 1}<path d={area(series[0]!.values)} fill={colorOf(series[0]!, 0)} fill-opacity="0.1" />{/if}
					{#each series as s, i (s.key)}
						<path d={path(s.values)} fill="none" stroke={colorOf(s, i)} stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
					{/each}
					{#if hover !== null}
						<line class="cross" x1={x(hover)} x2={x(hover)} y1={TOP} y2={TOP + plotH} />
						{#each series as s, i (s.key)}
							{@const v = s.values[hover]}
							{#if v !== null && v !== undefined}
								<circle cx={x(hover)} cy={y(v)} r="4" fill={colorOf(s, i)} class="dot" />
							{/if}
						{/each}
					{/if}
					<!-- the pointer layer: the keyboard equivalent is the arrow keys on the focusable wrapper -->
					<rect class="hit" role="presentation" x={LEFT} y={TOP} width={plotW} height={plotH} fill="transparent" onpointermove={setFromPointer} onpointerdown={setFromPointer} onpointerleave={() => (hover = null)} />
				</svg>
			</div>
			{#if hover !== null}
				<div class="tip" class:left={tipLeft} style:left="{x(hover)}px" role="status">
					<div class="when">{pointLabel(times[hover]!)}</div>
					{#each series as s, i (s.key)}
						<div class="row"><span class="line" style:background={colorOf(s, i)}></span><strong>{formatValue(s.values[hover], unit)}</strong> <span class="label">{s.label}</span></div>
					{/each}
				</div>
			{/if}
		{:else}
			<p class="nodata muted">No data for this range.</p>
		{/if}
	</div>

	{#if stats.length}
		<details class="table">
			<summary>Table</summary>
			<table>
				<thead><tr><th>Series</th><th class="num">Now</th><th class="num">Average</th><th class="num">Lowest</th><th class="num">Highest</th></tr></thead>
				<tbody>
					{#each stats as st (st.key)}
						{@const s = series.find((x) => x.key === st.key)}
						{#if s}
							<tr><td>{s.label}</td><td class="num">{formatValue(st.now, unit)}</td><td class="num">{formatValue(st.mean, unit)}</td><td class="num">{formatValue(st.min, unit)}</td><td class="num">{formatValue(st.max, unit)}</td></tr>
						{/if}
					{/each}
				</tbody>
			</table>
		</details>
	{/if}
</figure>

<style>
	/* The validated categorical order (blue, orange, aqua, yellow, magenta, green, violet, red), stepped for each surface. */
	.chart {
		--series-1: #2a78d6;
		--series-2: #eb6834;
		--series-3: #1baf7a;
		--series-4: #eda100;
		--series-5: #e87ba4;
		--series-6: #008300;
		--series-7: #6250d6;
		--series-8: #e34948;
	}
	@media (prefers-color-scheme: dark) {
		.chart {
			--series-1: #3987e5;
			--series-2: #d95926;
			--series-3: #199e70;
			--series-4: #c98500;
			--series-5: #d55181;
			--series-6: #0ca30c;
			--series-7: #9085e9;
			--series-8: #e66767;
		}
	}
	.chart {
		margin: 0;
		display: grid;
		/* minmax(0, …): an auto column would never get narrower than the svg's own width, so a chart could not shrink with its box and overlapped its neighbour */
		grid-template-columns: minmax(0, 1fr);
		gap: 0.5rem;
		min-width: 0;
		transition: opacity 0.15s;
	}
	.chart.dim {
		opacity: 0.55;
	}
	figcaption {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 0.8rem;
		flex-wrap: wrap;
	}
	.titles {
		display: flex;
		align-items: baseline;
		gap: 0.6rem;
		flex-wrap: wrap;
	}
	h3 {
		margin: 0;
		font-size: 0.95rem;
		text-transform: none;
		letter-spacing: 0;
		color: var(--text);
	}
	.small {
		font-size: 0.78rem;
	}
	.controls {
		display: flex;
		gap: 0.4rem;
		flex-wrap: wrap;
	}
	.legend {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-wrap: wrap;
		gap: 0.2rem 1rem;
		font-size: 0.8rem;
		color: var(--muted);
	}
	.legend li {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
	}
	.key {
		display: inline-block;
		width: 14px;
		height: 3px;
		border-radius: 2px;
	}
	.plot {
		position: relative;
		width: 100%;
		min-width: 0;
	}
	.focus {
		outline: none;
		border-radius: 6px;
	}
	.focus:focus-visible {
		box-shadow: 0 0 0 3px var(--accent-soft);
	}
	svg {
		display: block;
		overflow: visible;
	}
	.grid {
		stroke: var(--border);
		stroke-width: 1;
	}
	.axis {
		fill: var(--muted);
		font-size: 11px;
		font-variant-numeric: tabular-nums;
	}
	.cross {
		stroke: var(--muted);
		stroke-width: 1;
	}
	.dot {
		stroke: var(--panel);
		stroke-width: 2px;
	}
	.hit {
		cursor: crosshair;
		touch-action: none;
	}
	.tip {
		position: absolute;
		top: 4px;
		transform: translateX(12px);
		pointer-events: none;
		background: var(--panel);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.4rem 0.6rem;
		font-size: 0.8rem;
		box-shadow: 0 4px 14px #0003;
		z-index: 2;
		display: grid;
		gap: 0.15rem;
		white-space: nowrap;
	}
	.tip.left {
		transform: translateX(calc(-100% - 12px));
	}
	.when {
		color: var(--muted);
		font-size: 0.74rem;
		font-variant-numeric: tabular-nums;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}
	.row .line {
		display: inline-block;
		width: 10px;
		height: 3px;
		border-radius: 2px;
	}
	.row strong {
		font-variant-numeric: tabular-nums;
		color: var(--text);
	}
	.row .label {
		color: var(--muted);
	}
	.nodata {
		margin: 0;
		display: grid;
		place-items: center;
		height: 100%;
	}
	.table summary {
		cursor: pointer;
		font-size: 0.78rem;
		color: var(--muted);
	}
	.table table {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.82rem;
		margin-top: 0.4rem;
	}
	.table th {
		text-align: left;
		font-weight: 600;
		color: var(--muted);
		font-size: 0.74rem;
		padding: 0.25rem 0.5rem;
		border-bottom: 1px solid var(--border);
	}
	.table td {
		padding: 0.25rem 0.5rem;
		border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
	}
	.table .num {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
</style>
