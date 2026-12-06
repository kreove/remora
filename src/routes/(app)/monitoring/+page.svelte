<script lang="ts">
	import { onMount } from 'svelte';
	import LineChart from '#lib/components/LineChart.svelte';
	import { formatBytes, formatDateTime } from '#lib/format.ts';
	import { formatUptime, formatValue, GROUPS, RANGE_LABELS, RANGES, type Group, type Range, type ReportChart, type ReportResponse } from '#lib/reporting.ts';

	const STORE = 'remora.monitoring.range';
	/** The categorical palette has eight slots: more cores than that are not drawn one by one. */
	const MAX_CORES = 8;

	let range = $state<Range>('DAY');
	let data = $state<Partial<Record<Group, ReportResponse>>>({});
	let loading = $state<Record<Group, boolean>>({ system: false, network: false, disks: false });
	let errors = $state<Partial<Record<Group, string>>>({});
	let cores = $state(false);
	let iface = $state<string | null>(null);
	let disk = $state<string | null>(null);
	const seq: Record<Group, number> = { system: 0, network: 0, disks: 0 };

	async function load(group: Group): Promise<void> {
		const mine = ++seq[group];
		loading[group] = true;
		try {
			const res = await fetch(`/api/reporting?range=${range}&group=${group}`);
			const body = await res.json().catch(() => null);
			if (mine !== seq[group]) return;
			if (!res.ok) throw new Error(body?.message ?? `HTTP ${res.status}`);
			data[group] = body as ReportResponse;
			errors[group] = undefined;
		} catch (err) {
			if (mine === seq[group]) errors[group] = (err as Error).message;
		} finally {
			if (mine === seq[group]) loading[group] = false;
		}
	}

	function loadAll(): void {
		for (const g of GROUPS) void load(g);
	}

	function pick(r: Range): void {
		range = r;
		try {
			localStorage.setItem(STORE, r);
		} catch {
			// private mode: the choice just isn't remembered
		}
		loadAll();
	}

	onMount(() => {
		try {
			const saved = localStorage.getItem(STORE);
			if (saved && (RANGES as readonly string[]).includes(saved)) range = saved as Range;
		} catch {
			// not remembered
		}
		loadAll();
		const timer = setInterval(() => {
			if (document.visibilityState === 'visible') loadAll();
		}, 60_000);
		return () => clearInterval(timer);
	});

	const system = $derived(data.system);
	const network = $derived(data.network);
	const disks = $derived(data.disks);
	const busy = $derived(loading.system || loading.network || loading.disks);

	const chart = (r: ReportResponse | undefined, id: string): ReportChart | undefined => r?.charts.find((c) => c.id === id);

	const cpu = $derived(chart(system, 'cpu'));
	const cpuSeries = $derived.by(() => {
		if (!cpu) return [];
		if (!cores) return cpu.series.slice(0, 1).map((s) => ({ ...s, slot: 0 }));
		// With the cores drawn, the total steps back to neutral ink and each core keeps its own colour.
		return cpu.series.slice(0, MAX_CORES + 1).map((s, i) => (i === 0 ? { ...s, color: 'var(--text)' } : { ...s, slot: i - 1 }));
	});
	const coreCount = $derived(Math.max(0, (cpu?.series.length ?? 1) - 1));

	const netIface = $derived(iface && network?.interfaces?.includes(iface) ? iface : (network?.interfaces?.[0] ?? null));
	const net = $derived(netIface ? chart(network, `net:${netIface}`) : undefined);

	const selectedDisk = $derived(disk && disks?.disks?.some((d) => d.name === disk) ? disk : (disks?.disks?.[0]?.name ?? null));
	const io = $derived(selectedDisk ? chart(disks, `io:${selectedDisk}`) : undefined);

	const tiles = $derived.by(() => {
		const stat = (c: ReportChart | undefined, key: string) => c?.stats.find((s) => s.key === key);
		const cpuNow = stat(cpu, 'cpu');
		const mem = chart(system, 'memory');
		const arc = chart(system, 'arc');
		const load = chart(system, 'load');
		const hot = stat(chart(disks, 'temps'), 'hot');
		return [
			{ label: 'CPU', value: formatValue(cpuNow?.now, 'percent'), note: `average ${formatValue(cpuNow?.mean, 'percent')}` },
			{ label: 'Memory available', value: formatValue(stat(mem, 'available')?.now, 'bytes'), note: `lowest ${formatValue(stat(mem, 'available')?.min, 'bytes')}` },
			{ label: 'ZFS cache (ARC)', value: formatValue(stat(arc, 'arc')?.now, 'bytes'), note: `highest ${formatValue(stat(arc, 'arc')?.max, 'bytes')}` },
			{ label: 'Load, 1 minute', value: formatValue(stat(load, 'short')?.now, 'load'), note: `15 min ${formatValue(stat(load, 'long')?.now, 'load')}` },
			{ label: 'Hottest disk', value: formatValue(hot?.now, 'celsius'), note: `highest ${formatValue(hot?.max, 'celsius')}` },
			{ label: 'Uptime', value: formatUptime(system?.uptime), note: '' }
		];
	});

	const diskRows = $derived.by(() =>
		(disks?.disks ?? []).map((d) => {
			const t = chart(disks, `temp:${d.name}`)?.stats[0];
			const i = chart(disks, `io:${d.name}`);
			return { ...d, tempNow: t?.now ?? null, tempMax: t?.max ?? null, read: i?.stats.find((s) => s.key === 'reads')?.mean ?? null, write: i?.stats.find((s) => s.key === 'writes')?.mean ?? null };
		})
	);

	/** Each point is the average over this many seconds. */
	const stepText = $derived.by(() => {
		const s = system?.step ?? network?.step ?? disks?.step ?? 0;
		if (!s) return '';
		return s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 129600 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`;
	});

	function tempTone(c: number | null): string {
		return c === null ? '' : c >= 60 ? 'bad' : c >= 50 ? 'warn' : '';
	}
</script>

<header class="page-head">
	<div>
		<h1>Monitoring</h1>
		<p class="muted small">History of CPU, memory, network, disks and temperatures, read from the server (what TrueNAS calls Reporting). Nothing here changes anything.</p>
	</div>
	<div class="actions">
		{#if system}<span class="muted small" title="Each point is the average over {stepText}">Updated {formatDateTime(system.readAt)}{stepText ? ` · one point per ${stepText}` : ''}</span>{/if}
		<button type="button" onclick={loadAll} disabled={busy}>{busy ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

<div class="filters" role="group" aria-label="Time range">
	{#each RANGES as r (r)}
		<button type="button" class="seg" class:active={range === r} aria-pressed={range === r} onclick={() => pick(r)}>{RANGE_LABELS[r]}</button>
	{/each}
</div>

<section class="tiles" aria-label="Right now" class:dim={loading.system || loading.disks}>
	{#each tiles as t (t.label)}
		<div class="tile panel">
			<div class="muted small">{t.label}</div>
			<div class="value num">{t.value}</div>
			{#if t.note}<div class="muted small num">{t.note}</div>{/if}
		</div>
	{/each}
</section>

{#each GROUPS as g (g)}
	{#if errors[g]}<p class="panel error" role="alert">Could not read the {g === 'system' ? 'processor and memory' : g === 'network' ? 'network' : 'disk'} history: {errors[g]}</p>{/if}
{/each}

<section class="panel block" aria-label="Processor and memory">
	<h2>Processor and memory</h2>
	<div class="charts">
		{#if cpu && system}
			<LineChart title="CPU usage" subtitle="all cores together" times={system.times} series={cpuSeries} stats={cpu.stats.slice(0, cores ? MAX_CORES + 1 : 1)} unit="percent" {range} minTop={10} dim={loading.system}>
				{#snippet controls()}
					{#if coreCount > 1}
						<label class="check"><input type="checkbox" bind:checked={cores} /> Each core{coreCount > MAX_CORES ? ` (first ${MAX_CORES} of ${coreCount})` : ''}</label>
					{/if}
				{/snippet}
			</LineChart>
		{/if}
		{#if system && chart(system, 'cputemp')}
			{@const t = chart(system, 'cputemp')!}
			<LineChart title="CPU temperature" times={system.times} series={t.series.map((s) => ({ ...s, slot: 1 }))} stats={t.stats} unit="celsius" {range} zeroBased={false} dim={loading.system} />
		{/if}
		{#if system && chart(system, 'memory')}
			{@const m = chart(system, 'memory')!}
			<LineChart title="Memory available" subtitle="free plus what programs can get back" times={system.times} series={m.series} stats={m.stats} unit="bytes" {range} dim={loading.system} />
		{/if}
		{#if system && chart(system, 'arc')}
			{@const a = chart(system, 'arc')!}
			<LineChart title="ZFS cache (ARC) size" subtitle="it gives memory back when programs need it" times={system.times} series={a.series.map((s) => ({ ...s, slot: 2 }))} stats={a.stats} unit="bytes" {range} dim={loading.system} />
		{/if}
		{#if system && chart(system, 'load')}
			{@const l = chart(system, 'load')!}
			<LineChart title="System load" subtitle="processes waiting to run, averaged" times={system.times} series={l.series} stats={l.stats} unit="load" {range} dim={loading.system} />
		{/if}
		{#if !system && !errors.system}<p class="muted">Reading…</p>{/if}
	</div>
</section>

<section class="panel block" aria-label="Network">
	<h2>Network</h2>
	{#if net && network}
		<LineChart title="Traffic on {netIface}" subtitle="the busiest interface first" times={network.times} series={net.series} stats={net.stats} unit="bitsPerSec" {range} dim={loading.network}>
			{#snippet controls()}
				<div class="chips" role="group" aria-label="Interface">
					{#each network.interfaces ?? [] as n (n)}
						<button type="button" class="seg" class:active={n === netIface} aria-pressed={n === netIface} onclick={() => (iface = n)}>{n}</button>
					{/each}
				</div>
			{/snippet}
		</LineChart>
	{:else if !errors.network}
		<p class="muted">{network ? 'No interfaces reported.' : 'Reading…'}</p>
	{/if}
</section>

<section class="panel block" aria-label="Disks">
	<h2>Disks</h2>
	{#if disks && diskRows.length}
		<div class="scroll">
			<table class="disks">
				<thead>
					<tr><th>Disk</th><th>Model</th><th>Size</th><th class="num">Temperature</th><th class="num">Highest</th><th class="num">Read (average)</th><th class="num">Written (average)</th></tr>
				</thead>
				<tbody>
					{#each diskRows as d (d.name)}
						<tr class:selected={d.name === selectedDisk}>
							<td><button type="button" class="link mono" aria-pressed={d.name === selectedDisk} onclick={() => (disk = d.name)} title="Show the activity of {d.name}">{d.name}</button></td>
							<td>{d.model ?? '–'}{#if d.type}<span class="muted small type">{d.type}</span>{/if}</td>
							<td class="num">{d.size ? formatBytes(d.size) : '–'}</td>
							<td class="num {tempTone(d.tempNow)}">{formatValue(d.tempNow, 'celsius')}</td>
							<td class="num {tempTone(d.tempMax)}">{formatValue(d.tempMax, 'celsius')}</td>
							<td class="num">{formatValue(d.read, 'bytesPerSec')}</td>
							<td class="num">{formatValue(d.write, 'bytesPerSec')}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		<div class="charts">
			{#if io}
				<LineChart title="Activity of {selectedDisk}" subtitle="pick a disk in the table" times={disks.times} series={io.series} stats={io.stats} unit="bytesPerSec" {range} dim={loading.disks} />
			{/if}
			{#if chart(disks, 'temps')}
				{@const t = chart(disks, 'temps')!}
				<LineChart title="Disk temperatures" subtitle="of all {diskRows.length} disks" times={disks.times} series={t.series} stats={t.stats} unit="celsius" {range} zeroBased={false} dim={loading.disks} />
			{/if}
		</div>
	{:else if !errors.disks}
		<p class="muted">{disks ? 'No disks reported.' : 'Reading…'}</p>
	{/if}
</section>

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
	.filters,
	.chips {
		display: flex;
		gap: 0.3rem;
		flex-wrap: wrap;
	}
	.filters {
		margin-bottom: 0.9rem;
	}
	.seg {
		padding: 0.3rem 0.75rem;
		font-size: 0.85rem;
		background: transparent;
	}
	.seg.active {
		background: var(--accent-soft);
		border-color: var(--accent);
		color: var(--text);
		font-weight: 600;
	}
	.seg:hover:not(.active) {
		background: var(--panel-2);
	}
	.tiles {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
		gap: 0.7rem;
		margin-bottom: 1rem;
		transition: opacity 0.15s;
	}
	.tiles.dim {
		opacity: 0.6;
	}
	.tile {
		padding: 0.7rem 0.9rem;
	}
	.value {
		font-size: 1.5rem;
		font-weight: 600;
		line-height: 1.2;
	}
	.block {
		margin-bottom: 1.1rem;
		display: grid;
		gap: 0.8rem;
	}
	.block h2 {
		margin: 0;
	}
	.charts {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 440px), 1fr));
		gap: 1.4rem 1.6rem;
	}
	.error {
		color: var(--bad);
		margin: 0 0 1rem;
	}
	.check {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		font-size: 0.82rem;
		color: var(--muted);
		cursor: pointer;
	}
	.scroll {
		overflow-x: auto;
	}
	table.disks {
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
	tr.selected td {
		background: var(--accent-soft);
	}
	button.link {
		border: none;
		background: none;
		padding: 0;
		color: var(--accent);
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	.type {
		margin-left: 0.4rem;
	}
	td.warn {
		color: var(--warn);
	}
	td.bad {
		color: var(--bad);
	}
</style>
