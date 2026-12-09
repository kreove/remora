<script lang="ts">
	import type { FleetResponse, FleetServer } from '#lib/fleet.ts';
	import { formatBytes, formatDateTime, formatRelative } from '#lib/format.ts';
	import { serverLink } from '#lib/servers.ts';
	import { usageTone } from '#lib/status.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	// svelte-ignore state_referenced_locally
	let fleet = $state<FleetResponse>(data.fleet);
	let loading = $state(false);

	async function refresh(): Promise<void> {
		loading = true;
		try {
			const res = await fetch('/api/fleet');
			if (res.ok) fleet = (await res.json()) as FleetResponse;
		} finally {
			loading = false;
		}
	}
	$effect(() => {
		const timer = setInterval(() => void refresh(), 15_000);
		return () => clearInterval(timer);
	});

	const connected = (s: FleetServer) => s.state === 'ready' || s.state === 'fixtures';
	function tone(s: FleetServer): 'ok' | 'warn' | 'bad' {
		if (!connected(s)) return 'bad';
		if (s.notes.some((n) => n.tone === 'bad')) return 'bad';
		return s.notes.length ? 'warn' : 'ok';
	}
	const label = { ok: 'Fine', warn: 'Look at', bad: 'Problem' } as const;
</script>

<header class="page-head">
	<div>
		<h1>All servers</h1>
		<p class="muted small">Every TrueNAS server Remora is connected to, side by side. Open one to see all of its pages.</p>
	</div>
	<div class="actions">
		<span class="muted small" title={formatDateTime(fleet.readAt)}>Read {formatRelative(fleet.readAt)}</span>
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

<div class="grid">
	{#each fleet.servers as s (s.id)}
		{@const t = tone(s)}
		<section class="panel server" aria-label={s.name}>
			<header>
				<div class="title">
					<h2><a href={serverLink(s.id, '/')} data-sveltekit-reload>{s.name}</a></h2>
					<span class="muted small mono">{s.host}{s.hostname && s.hostname !== s.name ? ` · ${s.hostname}` : ''}{s.version ? ` · TrueNAS ${s.version}` : ''}</span>
				</div>
				<span class="badge {t}">{label[t]}</span>
			</header>

			{#if !connected(s)}
				<p class="problem" role="status">{s.problem ?? `Not connected (${s.state}).`}</p>
			{:else}
				<div class="pools">
					{#each s.pools as p (p.name)}
						{@const pct = p.usedFraction === null ? null : Math.round(p.usedFraction * 100)}
						<div class="pool">
							<div class="row">
								<a href={serverLink(s.id, `/space#pool-${p.name}`)} data-sveltekit-reload class="mono">{p.name}</a>
								<span class="muted small">{p.status === 'ONLINE' ? '' : `${p.status.toLowerCase()} · `}{pct === null ? '–' : `${pct}% full`}{p.usableLeft !== null ? ` · ${formatBytes(p.usableLeft)} left` : ''}</span>
							</div>
							<div class="bar {p.usedFraction === null ? '' : usageTone(p.usedFraction)}" role="img" aria-label="{pct ?? '?'}% of {p.name} used"><span style:width="{Math.min(100, pct ?? 0)}%"></span></div>
						</div>
					{:else}
						<p class="muted small">No pools.</p>
					{/each}
				</div>
				<dl class="facts">
					<div><dt>Alerts</dt><dd class:bad={s.alerts.red > 0}>{s.alerts.total}{s.alerts.red ? ` (${s.alerts.red} serious)` : ''}</dd></div>
					<div><dt>App updates</dt><dd>{s.appUpdates}</dd></div>
					<div><dt>Jobs running</dt><dd>{s.runningJobs}</dd></div>
					<div><dt>Changes</dt><dd>{s.canWrite ? 'allowed' : 'read-only'}</dd></div>
				</dl>
			{/if}

			{#if s.notes.length && connected(s)}
				<ul class="notes">
					{#each s.notes as n (n.key)}
						<li class={n.tone}><a href={n.href} data-sveltekit-reload>{n.text}</a></li>
					{/each}
				</ul>
			{:else if connected(s)}
				<p class="muted small">Nothing stands out.</p>
			{/if}
		</section>
	{/each}
</div>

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
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr));
		gap: 1rem;
		align-items: start;
	}
	.server {
		display: grid;
		gap: 0.8rem;
	}
	.server > header {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: 0.6rem;
	}
	.title {
		display: grid;
		min-width: 0;
	}
	h2 {
		margin: 0;
		font-size: 1.1rem;
		text-transform: none;
		letter-spacing: normal;
	}
	h2 a {
		color: var(--text);
		text-decoration: none;
	}
	h2 a:hover {
		text-decoration: underline;
	}
	.pools {
		display: grid;
		gap: 0.6rem;
	}
	.row {
		display: flex;
		justify-content: space-between;
		gap: 0.6rem;
		margin-bottom: 0.2rem;
		flex-wrap: wrap;
	}
	.facts {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(7rem, 1fr));
		gap: 0.5rem;
		margin: 0;
	}
	.facts dt {
		color: var(--muted);
		font-size: 0.75rem;
	}
	.facts dd {
		margin: 0;
		font-weight: 600;
	}
	.facts dd.bad {
		color: var(--bad);
	}
	.notes {
		margin: 0;
		padding: 0;
		list-style: none;
		display: grid;
		gap: 0.3rem;
	}
	.notes li {
		padding: 0.35rem 0.6rem;
		border-radius: 6px;
		font-size: 0.88rem;
	}
	.notes li.warn {
		background: color-mix(in srgb, var(--warn) 14%, transparent);
	}
	.notes li.bad {
		background: color-mix(in srgb, var(--bad) 14%, transparent);
	}
	.notes a {
		color: inherit;
		text-decoration: none;
	}
	.notes a:hover {
		text-decoration: underline;
	}
	.problem {
		margin: 0;
		color: var(--bad);
	}
</style>
