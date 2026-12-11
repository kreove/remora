<script lang="ts">
	import { onMount } from 'svelte';
	import { href } from '#lib/href.ts';
	import Sparkline from '#lib/components/Sparkline.svelte';
	import { alertMessage, formatBytes, formatDuration, formatPercent, formatRate, formatRelative, toEpochMs } from '#lib/format.ts';
	import type { FleetResponse } from '#lib/fleet.ts';
	import type { Glance } from '#lib/glance.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import { serverLink } from '#lib/servers.ts';
	import { taskState } from '#lib/snapshots.ts';
	import { describeDays } from '#lib/space.ts';
	import { alertTone, jobTone, poolTone, usageTone } from '#lib/status.ts';

	const live = getLive();

	// --- the digest of the newer pages (services, updates, disks, quotas, certificates, growth), the audit log's newest entries and the other servers ---
	interface AuditRow {
		at: string;
		user: { id: string; name: string };
		action: string;
		target: string;
		outcome: string;
		server?: string;
	}
	let ov = $state<{ glance: Glance; audit: AuditRow[] | null } | null>(null);
	let fleet = $state<FleetResponse | null>(null);

	async function loadMore(): Promise<void> {
		try {
			const [a, b] = await Promise.all([fetch('/api/overview'), fetch('/api/fleet')]);
			if (a.ok) ov = await a.json();
			if (b.ok) fleet = await b.json();
		} catch {
			// the live figures above still work; this is the extra
		}
	}
	onMount(() => {
		void loadMore();
		const timer = setInterval(() => void loadMore(), 60_000);
		return () => clearInterval(timer);
	});

	const glance = $derived(ov?.glance ?? null);
	const apps = $derived.by(() => {
		const list = live.apps;
		return { total: list.length, running: list.filter((a) => a.state === 'RUNNING').length, updates: list.filter((a) => a.upgrade_available === true).length, crashed: list.filter((a) => a.state === 'CRASHED').length };
	});
	const shares = $derived({ smb: live.smbShares.filter((x) => x.enabled !== false).length, nfs: live.nfsShares.filter((x) => x.enabled !== false).length });
	const tasks = $derived({ total: live.snapshotTasks.filter((t) => t.enabled !== false).length, failing: live.snapshotTasks.filter((t) => taskState(t.state).state === 'ERROR').length });
	const recentJobs = $derived(live.jobs.toSorted((a, b) => (toEpochMs(b.time_started) ?? 0) - (toEpochMs(a.time_started) ?? 0)).slice(0, 5));
	const multi = $derived((fleet?.servers.length ?? 0) > 1);
	const connected = (state: string) => state === 'ready' || state === 'fixtures';

	function growth(name: string): string | null {
		const g = glance?.pools.find((p) => p.name === name);
		if (!g) return null;
		const parts: string[] = [];
		if (g.change7 !== null) parts.push(`${g.change7 < 0 ? '−' : '+'}${formatBytes(Math.abs(g.change7))} in 7 days`);
		const f = g.forecast;
		if (f?.state === 'ok' && f.daysLeft !== null) parts.push(`full in ${describeDays(f.daysLeft)}`);
		else if (f?.state === 'flat') parts.push('not growing');
		else if (f?.state === 'shrinking') parts.push('shrinking');
		return parts.length ? parts.join(' · ') : null;
	}

	function outcomeTone(outcome: string): string {
		return outcome === 'ok' ? 'ok' : outcome === 'failed' || outcome === 'refused' ? 'bad' : outcome === 'started' ? 'info' : outcome === 'unknown' ? 'warn' : '';
	}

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
		<p class="muted">Or, if this Remora keeps a servers file (<code>REMORA_SERVERS_FILE</code>), an administrator can add the server on the <a href={href('/servers')}>Servers page</a> instead: the first one added becomes the main server.</p>
	</section>
{/if}

{#if glance?.notes.length}
	<section class="panel look" aria-label="Needs a look">
		<h2>Needs a look</h2>
		<ul>
			{#each glance.notes as n (n.text)}
				<li><span class="badge {n.tone}">{n.tone === 'bad' ? 'Urgent' : n.tone === 'warn' ? 'Check' : 'Note'}</span> <a href={href(n.href)}>{n.text}</a></li>
			{/each}
		</ul>
	</section>
{/if}

<section class="grid pools" aria-label="Pools">
	{#each live.pools as pool (pool.id ?? pool.name)}
		{@const used = usage(pool)}
		{@const scan = scanText(pool.scan)}
		{@const g = growth(String(pool.name))}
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
			{#if g}<a class="muted small growth" href={href('/space#pool-' + String(pool.name))}>{g}</a>{/if}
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

<section class="grid glance" aria-label="At a glance">
	{#if glance}
		<a class="panel tile" href={href('/system')}>
			<h2>Services</h2>
			{#each glance.services.slice(0, 4) as s (s.name)}
				<div class="line"><span class="dot {s.running ? 'ok' : 'bad'}"></span>{s.label} <span class="muted">{s.running ? 'running' : 'stopped'}{s.running && !s.atBoot ? ' · not at boot' : ''}</span></div>
			{:else}
				<p class="muted small">No services listed.</p>
			{/each}
			{#if glance.nfsClients !== null}<div class="muted small num">{glance.nfsClients} NFS client{glance.nfsClients === 1 ? '' : 's'} connected</div>{/if}
		</a>
		<a class="panel tile" href={href('/system')}>
			<h2>TrueNAS</h2>
			<div class="big">{glance.update?.current ?? live.system?.version ?? '—'}</div>
			{#if glance.update?.code === 'REBOOT_REQUIRED'}
				<span class="badge warn">Restart needed</span>
			{:else if glance.update?.newVersion}
				<span class="badge info">{glance.update.newVersion} available</span>
			{:else if glance.update}
				<span class="badge ok">Up to date</span>
			{:else}
				<span class="muted small">Update status unknown</span>
			{/if}
			<div class="muted small">Uptime {live.system ? formatDuration(Number(live.system.uptime_seconds)) : '—'}</div>
		</a>
		<a class="panel tile" href={href('/zfs')}>
			<h2>Disks</h2>
			{#if glance.disks}
				{#if glance.disks.hottest}
					<div class="big num">{glance.disks.hottest.temperature} °C</div>
					<div class="muted small">hottest: {glance.disks.hottest.name} ({glance.disks.hottest.pool}){#if glance.disks.hottest.tone} <span class="badge {glance.disks.hottest.tone}">hot</span>{/if}</div>
				{:else}
					<div class="big num">{glance.disks.count}</div>
					<div class="muted small">disks, no temperature readings</div>
				{/if}
				<div class="small">{#if glance.disks.withErrors}<span class="badge warn">{glance.disks.withErrors} with errors</span>{:else}<span class="muted">{glance.disks.count} disks, no errors counted</span>{/if}</div>
			{:else}
				<p class="muted small">Could not be read.</p>
			{/if}
		</a>
		<a class="panel tile" href={href('/datasets')}>
			<h2>Quotas</h2>
			{#if glance.quotas}
				{#each glance.quotas.top as q (q.dataset + q.kind)}
					<div class="qrow">
						<span class="mono qname" title={q.kind === 'refquota' ? q.dataset + ' (the dataset itself)' : q.dataset}>{q.dataset.split('/').slice(-2).join('/')}</span>
						<span class="num">{q.percent}%</span>
						<div class="bar {q.tone}"><span style:width="{Math.min(100, q.percent)}%"></span></div>
					</div>
				{:else}
					<p class="muted small">No dataset has a quota.</p>
				{/each}
			{:else}
				<p class="muted small">Could not be read.</p>
			{/if}
		</a>
		<a class="panel tile" href={href('/network')}>
			<h2>Certificate</h2>
			{#if glance.certificate}
				<div class="big num">{glance.certificate.daysLeft < 0 ? 'Expired' : `${glance.certificate.daysLeft} days`}</div>
				<div class="muted small">{glance.certificate.daysLeft < 0 ? `${glance.certificate.name} has ended` : `until ${glance.certificate.name} ends`} {#if glance.certificate.tone}<span class="badge {glance.certificate.tone}">renew soon</span>{/if}</div>
			{:else}
				<p class="muted small">No certificate end date known.</p>
			{/if}
		</a>
	{/if}
	<a class="panel tile" href={href('/apps')}>
		<h2>Apps</h2>
		<div class="big num">{apps.running}<span class="muted of"> / {apps.total}</span></div>
		<div class="small">
			<span class="muted">running</span>
			{#if apps.updates}<span class="badge info">{apps.updates} update{apps.updates === 1 ? '' : 's'}</span>{/if}
			{#if apps.crashed}<span class="badge bad">{apps.crashed} crashed</span>{/if}
		</div>
	</a>
	<a class="panel tile" href={href('/shares')}>
		<h2>Shares</h2>
		<div class="big num">{shares.smb + shares.nfs}</div>
		<div class="muted small num">{shares.smb} SMB · {shares.nfs} NFS, switched on</div>
	</a>
	<a class="panel tile" href={href('/snapshots')}>
		<h2>Snapshots</h2>
		<div class="big num">{tasks.total}</div>
		<div class="small"><span class="muted">scheduled task{tasks.total === 1 ? '' : 's'}</span> {#if tasks.failing}<span class="badge bad">{tasks.failing} failing</span>{/if}</div>
	</a>
</section>

{#if glance?.problems.length}
	<p class="muted small" role="status">Some figures above could not be read: {glance.problems.join('; ')}</p>
{/if}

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

<section class="grid lists" aria-label="Activity">
	<article class="panel">
		<h2>Recent jobs</h2>
		{#each recentJobs as job (job.id)}
			<div class="item">
				<span class="badge {jobTone(job.state)}">{job.state}</span>
				<span class="text">{job.description || job.method}</span>
				<span class="muted small when">{formatRelative(toEpochMs(job.time_started))}</span>
			</div>
		{:else}
			<p class="muted">No jobs started from Remora yet.</p>
		{/each}
		<a href={href('/jobs')}>All jobs →</a>
	</article>
	{#if ov?.audit}
		<article class="panel">
			<h2>Recent changes</h2>
			{#each ov.audit as e (e.at + e.action + e.target)}
				<div class="item">
					<span class="badge {outcomeTone(e.outcome)}">{e.outcome}</span>
					<span class="text">{e.user.name}: {e.target}{#if e.server} <span class="badge">{e.server}</span>{/if}</span>
					<span class="muted small when">{formatRelative(Date.parse(e.at))}</span>
				</div>
			{:else}
				<p class="muted">Nothing recorded yet.</p>
			{/each}
			<a href={href('/audit')}>The whole audit log →</a>
		</article>
	{/if}
</section>

{#if multi && fleet}
	<section class="panel" aria-label="Servers">
		<h2>Servers</h2>
		{#each fleet.servers as s (s.id)}
			<div class="item">
				<span class="badge {connected(s.state) ? 'ok' : 'bad'}">{connected(s.state) ? 'Connected' : 'Unreachable'}</span>
				<span class="text"><a href={serverLink(s.id, '/')} data-sveltekit-reload>{s.name}</a>
					{#if connected(s.state)}
						<span class="muted small">{s.pools.map((p) => `${p.name} ${p.usedFraction === null ? '' : formatPercent(p.usedFraction * 100, 0)}`.trim()).join(' · ')}{s.alerts.total ? ` · ${s.alerts.total} alert${s.alerts.total === 1 ? '' : 's'}` : ''}{s.appUpdates ? ` · ${s.appUpdates} app update${s.appUpdates === 1 ? '' : 's'}` : ''}</span>
					{:else}
						<span class="muted small">{s.problem ?? 'Not connected.'}</span>
					{/if}
				</span>
			</div>
		{/each}
		<a href={href('/fleet')}>All servers →</a>
	</section>
{/if}

<style>
	.look {
		margin-bottom: 1rem;
		border-color: var(--warn);
	}
	.look ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.35rem;
	}
	.look a {
		color: var(--text);
	}
	.growth {
		text-decoration: none;
	}
	.glance {
		grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
	}
	.tile {
		color: inherit;
		text-decoration: none;
		display: grid;
		gap: 0.3rem;
		align-content: start;
	}
	.tile:hover {
		border-color: var(--accent);
	}
	.tile .big {
		margin-bottom: 0;
	}
	.of {
		font-size: 1rem;
		font-weight: 400;
	}
	.line {
		font-size: 0.9rem;
	}
	.dot {
		display: inline-block;
		width: 8px;
		height: 8px;
		border-radius: 50%;
		margin-right: 0.45rem;
		background: var(--muted);
	}
	.dot.ok {
		background: var(--ok);
	}
	.dot.bad {
		background: var(--bad);
	}
	.qrow {
		display: grid;
		grid-template-columns: 1fr auto;
		gap: 0.1rem 0.5rem;
		font-size: 0.85rem;
	}
	.qrow .bar {
		grid-column: 1 / -1;
	}
	.qname {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.when {
		margin-left: auto;
		white-space: nowrap;
	}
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
