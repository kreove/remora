<script lang="ts">
	import { href } from '#lib/href.ts';
	import Sparkline from '#lib/components/Sparkline.svelte';
	import { alertMessage, formatBytes, formatDuration, formatPercent, formatRate, formatRelative, toEpochMs } from '#lib/format.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import { alertTone, poolTone, usageTone } from '#lib/status.ts';

	const live = getLive();

	const series = (key: 'netRxBps' | 'netTxBps' | 'diskReadBps' | 'diskWriteBps' | 'arcHitPct') =>
		live.realtime.map((s) => s[key]);

	const alertCounts = $derived.by(() => {
		const counts = { bad: 0, warn: 0, info: 0 };
		for (const a of live.activeAlerts) {
			const tone = alertTone(a.level);
			if (tone === 'bad' || tone === 'warn' || tone === 'info') counts[tone]++;
		}
		return counts;
	});

	function usage(pool: (typeof live.pools)[number]): number {
		const size = Number(pool.size) || 0;
		return size ? (Number(pool.allocated) || 0) / size : 0;
	}

	interface Scan {
		function?: string | null;
		state?: string | null;
		percentage?: number | null;
		end_time?: unknown;
		errors?: number | null;
	}

	function scanText(scan: unknown): string | null {
		const s = scan as Scan | null | undefined;
		if (!s?.function) return null;
		const what = s.function === 'SCRUB' ? 'Scrub' : s.function === 'RESILVER' ? 'Resilver' : s.function;
		if (s.state === 'SCANNING') return `${what} running · ${formatPercent(s.percentage ?? null, 0)}`;
		const ended = formatRelative(toEpochMs(s.end_time));
		const errors = s.errors ? ` · ${s.errors} errors` : '';
		return `Last ${what.toLowerCase()} ${ended}${errors}`;
	}
</script>

{#if live.connection.state === 'unconfigured'}
	<section class="panel setup">
		<h1>Connect Remora to TrueNAS</h1>
		<p class="error">{live.connection.error?.message}</p>
		<ol>
			<li>Copy <code>.env.example</code> to <code>.env</code>.</li>
			<li>Set <code>TRUENAS_HOST</code> and a <strong>read-only</strong> <code>TRUENAS_API_KEY</code>.</li>
			<li>Pin the certificate: <code>npm run tls:fingerprint</code>, then paste the value into <code>TRUENAS_TLS_FINGERPRINT</code>.</li>
			<li>Restart Remora.</li>
		</ol>
	</section>
{/if}

<section class="grid pools" aria-label="Pools">
	{#each live.pools as pool (pool.id ?? pool.name)}
		{@const used = usage(pool)}
		{@const scan = scanText(pool.scan)}
		<article class="panel pool" id="pool-{pool.name}">
			<div class="head">
				<h2>{pool.name}</h2>
				<span class="badge {poolTone(pool.status, pool.healthy)}">{pool.status}</span>
			</div>
			<div class="big num">{formatPercent(used * 100, 0)}</div>
			<div class="bar {usageTone(used)}"><span style:width="{used * 100}%"></span></div>
			<div class="muted small num">
				{#if pool.usable_left !== undefined && pool.usable_left !== null}
					<strong class="left">{formatBytes(pool.usable_left)} left for data</strong> · {formatBytes(Number(pool.allocated))} of {formatBytes(Number(pool.size))} raw disk space used (parity included)
				{:else}
					{formatBytes(Number(pool.allocated))} used · {formatBytes(Number(pool.free))} free of {formatBytes(Number(pool.size))}
				{/if}
			</div>
			{#if pool.status_detail || pool.warning}
				<div class="warn small">{pool.status_detail ?? 'Pool reports a warning'}</div>
			{/if}
			{#if scan}<div class="muted small">{scan}</div>{/if}
		</article>
	{:else}
		{#if live.connection.state === 'ready' || live.connection.state === 'fixtures'}
			<div class="panel empty">No pools.</div>
		{:else if live.connection.state !== 'unconfigured'}
			<div class="panel empty">Waiting for TrueNAS…</div>
		{/if}
	{/each}
</section>

<section class="grid stats" aria-label="Live statistics">
	<article class="panel">
		<h2>Network</h2>
		<div class="pair num">
			<span><span class="key rx"></span>↓ {formatRate(live.latest?.netRxBps)}</span>
			<span><span class="key tx"></span>↑ {formatRate(live.latest?.netTxBps)}</span>
		</div>
		<Sparkline
			series={[
				{ values: series('netRxBps'), color: 'var(--accent)', label: 'rx' },
				{ values: series('netTxBps'), color: 'var(--info)', label: 'tx' }
			]}
		/>
	</article>
	<article class="panel">
		<h2>Disk I/O</h2>
		<div class="pair num">
			<span><span class="key rx"></span>Read {formatRate(live.latest?.diskReadBps)}</span>
			<span><span class="key tx"></span>Write {formatRate(live.latest?.diskWriteBps)}</span>
		</div>
		<Sparkline
			series={[
				{ values: series('diskReadBps'), color: 'var(--accent)', label: 'read' },
				{ values: series('diskWriteBps'), color: 'var(--info)', label: 'write' }
			]}
		/>
	</article>
	<article class="panel">
		<h2>ARC hit rate</h2>
		<div class="big num">{formatPercent(live.latest?.arcHitPct)}</div>
		<div class="muted small num">
			ARC {formatBytes(live.latest?.arcSize)}
			{#if live.latest?.memTotal}of {formatBytes(live.latest.memTotal)} RAM{/if}
		</div>
		<Sparkline series={[{ values: series('arcHitPct'), color: 'var(--ok)', label: 'arc' }]} height={28} />
	</article>
	<a class="panel alerts-tile" href={href('/alerts')}>
		<h2>Alerts</h2>
		<div class="big num">{live.activeAlerts.length}</div>
		<div class="small">
			{#if alertCounts.bad}<span class="badge bad">{alertCounts.bad} critical/error</span>{/if}
			{#if alertCounts.warn}<span class="badge warn">{alertCounts.warn} warning</span>{/if}
			{#if alertCounts.info}<span class="badge info">{alertCounts.info} info</span>{/if}
			{#if !live.activeAlerts.length}<span class="muted">All clear</span>{/if}
		</div>
	</a>
</section>

<section class="grid lists">
	<article class="panel">
		<h2>Active alerts</h2>
		{#each live.activeAlerts.slice(0, 6) as alert (alert.uuid ?? alert.id)}
			<div class="item">
				<span class="badge {alertTone(alert.level)}">{alert.level}</span>
				<span class="text">{alertMessage(alert)}</span>
			</div>
		{:else}
			<p class="muted">No active alerts.</p>
		{/each}
		{#if live.activeAlerts.length > 6}<a href={href('/alerts')}>All {live.activeAlerts.length} alerts →</a>{/if}
	</article>
	<article class="panel">
		<h2>System</h2>
		{#if live.system}
			<dl>
				<dt>Host</dt>
				<dd class="mono">{live.system.hostname}</dd>
				<dt>Version</dt>
				<dd>TrueNAS {live.system.version}</dd>
				<dt>Uptime</dt>
				<dd>{formatDuration(Number(live.system.uptime_seconds))}</dd>
				<dt>CPU</dt>
				<dd>{live.system.model} · {live.system.cores} threads{live.latest?.cpuPct != null ? ` · ${formatPercent(live.latest.cpuPct, 0)} busy` : ''}</dd>
				<dt>Memory</dt>
				<dd>{formatBytes(Number(live.system.physmem))}{live.system.ecc_memory ? ' ECC' : ''}</dd>
			</dl>
		{:else}
			<p class="muted">No system information yet.</p>
		{/if}
	</article>
</section>

<style>
	.left {
		color: var(--text);
	}
	.grid {
		display: grid;
		gap: 1rem;
		margin-bottom: 1rem;
	}
	.pools {
		grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
	}
	.stats {
		grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
	}
	.lists {
		grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
	}
	.pool {
		display: grid;
		gap: 0.45rem;
		scroll-margin-top: 5rem;
	}
	.pool:target {
		border-color: var(--accent);
	}
	.head {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
	}
	.head h2 {
		margin: 0;
		font-size: 1rem;
		text-transform: none;
		letter-spacing: 0;
		color: var(--text);
	}
	.big {
		font-size: 1.7rem;
		font-weight: 650;
		line-height: 1.1;
		margin-bottom: 0.3rem;
	}
	.small {
		font-size: 0.8rem;
	}
	.warn {
		color: var(--warn);
	}
	.error {
		color: var(--bad);
	}
	.pair {
		display: grid;
		gap: 0.15rem;
		margin-bottom: 0.5rem;
		font-weight: 600;
	}
	.key {
		display: inline-block;
		width: 8px;
		height: 8px;
		border-radius: 2px;
		margin-right: 0.4rem;
	}
	.key.rx {
		background: var(--accent);
	}
	.key.tx {
		background: var(--info);
	}
	.alerts-tile {
		color: inherit;
		text-decoration: none;
	}
	.alerts-tile:hover {
		border-color: var(--accent);
	}
	.alerts-tile .small {
		display: flex;
		flex-wrap: wrap;
		gap: 0.3rem;
	}
	.item {
		display: flex;
		gap: 0.6rem;
		align-items: baseline;
		padding: 0.4rem 0;
		border-bottom: 1px solid var(--border);
	}
	.item:last-of-type {
		border-bottom: none;
	}
	.text {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.35rem 1rem;
		margin: 0;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
	}
	.setup {
		margin-bottom: 1rem;
	}
	.setup ol {
		margin: 0;
		padding-left: 1.2rem;
		display: grid;
		gap: 0.3rem;
	}
	code {
		font-family: var(--mono);
		font-size: 0.9em;
		background: var(--panel-2);
		padding: 0.05rem 0.3rem;
		border-radius: 4px;
	}
</style>
