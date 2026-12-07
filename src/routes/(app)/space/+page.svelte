<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import LineChart from '#lib/components/LineChart.svelte';
	import { formatBytes, formatDateTime, formatPercent, formatRelative } from '#lib/format.ts';
	import type { Range } from '#lib/reporting.ts';
	import { describeDays, type SpacePool } from '#lib/space.ts';
	import { usageTone } from '#lib/status.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let loading = $state(false);
	let showAll = $state<Record<string, boolean>>({});
	const SHOWN = 12;

	async function refresh(): Promise<void> {
		loading = true;
		try {
			await invalidateAll();
		} finally {
			loading = false;
		}
	}

	const space = $derived(data.space);

	/** The tick labels of the chart follow how much history there is. */
	function rangeFor(pool: SpacePool): Range {
		const t = pool.history.times;
		const days = t.length > 1 ? (t[t.length - 1]! - t[0]!) / 86400 : 0;
		return days <= 1.5 ? 'DAY' : days <= 10 ? 'WEEK' : days <= 60 ? 'MONTH' : 'YEAR';
	}

	function signed(bytes: number | null): string {
		if (bytes === null) return '–';
		if (Math.abs(bytes) < 1024 * 1024) return '±0';
		return `${bytes > 0 ? '+' : '−'}${formatBytes(Math.abs(bytes))}`;
	}

	function changeTone(bytes: number | null): string {
		return bytes !== null && bytes > 1024 ** 3 ? 'grew' : '';
	}

	function forecastText(p: SpacePool): string {
		const f = p.forecast;
		switch (f.state) {
			case 'too-little':
				return 'Not enough history yet for a forecast: Remora needs three samples over at least two days.';
			case 'flat':
				return `Not growing: the line through the last ${f.days} days is flat.`;
			case 'shrinking':
				return `Shrinking: about ${formatBytes(Math.abs(f.perDay ?? 0))} less a day over the last ${f.days} days.`;
			case 'ok':
				return `Growing about ${formatBytes(f.perDay)} a day (a straight line through the last ${f.days} days). At that rate the usable space is used up in ${describeDays(f.daysLeft ?? 0)}, around ${new Date(f.fullAt ?? 0).toLocaleDateString()}.`;
		}
	}
</script>

<header class="page-head">
	<div>
		<h1>Space</h1>
		<p class="muted small">Where each pool's space went, and how fast it is filling. Read from the server; nothing here changes anything.</p>
	</div>
	<div class="actions">
		{#if space}<span class="muted small" title={formatDateTime(space.readAt)}>Read {formatRelative(space.readAt)}</span>{/if}
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

{#if data.problem}
	<p class="panel error" role="alert">Could not read the datasets: {data.problem}</p>
{/if}

{#if space}
	<p class="muted small history">
		{#if space.recordingSince}Growth and the forecast come from Remora's own record, kept since {formatDateTime(space.recordingSince)} (TrueNAS keeps no such history). A sample is taken a few times a day.{:else}Remora has no samples yet; one is taken when this page is read.{/if}
		{#if space.historyNote}<span class="warn-text"> {space.historyNote}</span>{/if}
	</p>

	{#each space.pools as pool (pool.name)}
		{@const frac = pool.total ? pool.used / pool.total : 0}
		{@const rawFrac = pool.size ? (pool.allocated ?? 0) / pool.size : 0}
		{@const rows = showAll[pool.name] ? pool.datasets : pool.datasets.slice(0, SHOWN)}
		<article class="panel pool" id="pool-{pool.name}">
			<h2>{pool.name}</h2>
			<div class="bar {usageTone(frac)}" role="img" aria-label="{formatPercent(frac * 100, 0)} of the usable space used"><span style:width="{frac * 100}%"></span></div>

			<div class="tiles">
				<div class="tile"><div class="muted small">Used</div><div class="value num">{formatBytes(pool.used)}</div><div class="muted small num">{formatPercent(frac * 100, 1)} of {formatBytes(pool.total)} usable</div></div>
				<div class="tile"><div class="muted small">Left for data</div><div class="value num">{formatBytes(pool.left)}</div><div class="muted small">after parity and ZFS's own reserve</div></div>
				<div class="tile"><div class="muted small">Raw disk space</div><div class="value num">{formatPercent(rawFrac * 100, 0)}</div><div class="muted small num">{formatBytes(pool.allocated)} of {formatBytes(pool.size)}, parity included</div></div>
				<div class="tile"><div class="muted small">Snapshots hold</div><div class="value num">{formatBytes(pool.snapshots)}</div><div class="muted small num">{pool.used ? formatPercent((pool.snapshots / pool.used) * 100, 1) : '–'} of what is used</div></div>
			</div>

			<p class="forecast" class:soon={pool.forecast.state === 'ok' && (pool.forecast.daysLeft ?? Infinity) < 90}>{forecastText(pool)}</p>
			{#each pool.notes as note (note)}<p class="muted small note">{note}</p>{/each}

			{#if pool.history.times.length > 1}
				<LineChart
					title="Space used on {pool.name}"
					subtitle="usable space, one point per recorded sample (of {formatBytes(pool.total)})"
					times={pool.history.times}
					series={[{ key: 'used', label: 'Used', values: pool.history.used, slot: 0 }]}
					unit="bytes"
					range={rangeFor(pool)}
					zeroBased={false}
				/>
			{:else}
				<p class="muted small">The chart appears once Remora has recorded a second sample.</p>
			{/if}

			<section aria-label="Datasets of {pool.name} by size">
				<h3>Biggest datasets</h3>
				<p class="muted small">What each dataset holds itself, without the datasets below it, so the rows add up to what the pool has used.</p>
				<div class="scroll">
					<table>
						<thead>
							<tr><th>Dataset</th><th class="num">Holds</th><th class="share">Share of the pool</th><th class="num">Its snapshots</th><th class="num">Last 7 days</th><th class="num">Last 30 days</th></tr>
						</thead>
						<tbody>
							{#each rows as d (d.name)}
								<tr>
									<td class="mono">{d.name}{#if d.type === 'VOLUME'} <span class="muted small">volume</span>{/if}</td>
									<td class="num">{formatBytes(d.holds)}</td>
									<td class="share"><div class="bar slim" aria-hidden="true"><span style:width="{d.share * 100}%"></span></div><span class="num small">{formatPercent(d.share * 100, d.share < 0.1 ? 1 : 0)}</span></td>
									<td class="num">{d.snapshots > 0 ? formatBytes(d.snapshots) : '–'}</td>
									<td class="num {changeTone(d.change7)}">{signed(d.change7)}</td>
									<td class="num {changeTone(d.change30)}">{signed(d.change30)}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
				{#if pool.datasets.length > SHOWN}
					<button type="button" class="more" onclick={() => (showAll[pool.name] = !showAll[pool.name])}>{showAll[pool.name] ? `Show the biggest ${SHOWN}` : `Show all ${pool.datasets.length}`}</button>
				{/if}
			</section>
		</article>
	{:else}
		<p class="panel empty">TrueNAS lists no pools.</p>
	{/each}
{/if}

<style>
	.page-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 1rem;
		margin-bottom: 0.8rem;
	}
	.page-head h1 {
		margin: 0;
	}
	.page-head p {
		margin: 0.2rem 0 0;
		max-width: 60ch;
	}
	.actions {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		flex-wrap: wrap;
		justify-content: flex-end;
	}
	.small {
		font-size: 0.8rem;
	}
	.history {
		margin: 0 0 1rem;
		max-width: 80ch;
	}
	.warn-text {
		color: var(--warn);
	}
	button {
		font: inherit;
		padding: 0.4rem 0.8rem;
		border-radius: 6px;
		border: 1px solid var(--border);
		background: var(--panel-2);
		color: var(--text);
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.error {
		color: var(--bad);
	}
	.pool {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.9rem;
		margin-bottom: 1.2rem;
	}
	.pool h2,
	.pool h3 {
		margin: 0;
	}
	.pool section p {
		margin: 0.15rem 0 0.4rem;
	}
	.tiles {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
		gap: 0.7rem;
	}
	.tile {
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 0.6rem 0.8rem;
	}
	.value {
		font-size: 1.4rem;
		font-weight: 600;
		line-height: 1.2;
	}
	.forecast {
		margin: 0;
		font-size: 0.95rem;
	}
	.forecast.soon {
		color: var(--warn);
	}
	.note {
		margin: -0.5rem 0 0;
	}
	.scroll {
		overflow-x: auto;
	}
	table {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.85rem;
	}
	th {
		text-align: left;
		font-weight: 600;
		color: var(--muted);
		font-size: 0.75rem;
		padding: 0.3rem 0.5rem;
		border-bottom: 1px solid var(--border);
		white-space: nowrap;
	}
	td {
		padding: 0.3rem 0.5rem;
		border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
	}
	th.num,
	td.num {
		text-align: right;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
	td.grew {
		color: var(--warn);
	}
	.share {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-width: 150px;
	}
	td.share {
		border-bottom: none;
		border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
	}
	.share .bar {
		flex: 1;
	}
	.bar.slim {
		height: 6px;
	}
	.more {
		margin-top: 0.5rem;
		font-size: 0.82rem;
		padding: 0.25rem 0.7rem;
	}
</style>
