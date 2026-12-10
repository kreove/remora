<script lang="ts">
	import { invalidate } from '$app/navigation';
	import { auditFilterQuery, matchesAudit, NO_SERVER, OUTCOMES, type AuditFilter } from '#lib/audit-filter.ts';
	import { formatRelative } from '#lib/format.ts';
	import type { Tone } from '#lib/status.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let q = $state('');
	let user = $state('');
	let server = $state('');
	let outcome = $state('');
	let fromDate = $state('');
	let toDate = $state('');

	// The days are the person's own: from the start of the first one to the end of the last.
	const filter = $derived<AuditFilter>({
		...(q.trim() ? { q: q.trim() } : {}),
		...(user ? { user } : {}),
		...(server ? { server } : {}),
		...(outcome ? { outcome } : {}),
		...(fromDate ? { from: new Date(`${fromDate}T00:00:00`).getTime() } : {}),
		...(toDate ? { to: new Date(`${toDate}T23:59:59.999`).getTime() } : {})
	});
	const active = $derived(Object.keys(filter).length > 0);
	const entries = $derived(data.entries.filter((e) => matchesAudit(e, filter)));
	const users = $derived([...new Map(data.entries.map((e) => [e.user.id, e.user.name] as const)).entries()].sort((a, b) => a[1].localeCompare(b[1])));
	const primaryName = $derived(data.servers.find((x) => x.primary)?.name ?? 'The first server');
	const others = $derived(data.servers.filter((x) => !x.primary));
	// The download covers the whole log, not only the newest entries shown here.
	const exportHref = $derived(`/api/audit/export${active ? `?${auditFilterQuery(filter)}` : ''}`);
	function clear(): void {
		q = user = server = outcome = fromDate = toDate = '';
	}

	function tone(outcome: string): Tone {
		switch (outcome) {
			case 'ok':
				return 'ok';
			case 'failed':
			case 'refused':
				return 'bad';
			case 'unknown':
				return 'warn';
			case 'started':
				return 'info';
			default:
				return '';
		}
	}
</script>

<div class="top">
	<h1>Audit</h1>
	<input type="search" bind:value={q} placeholder="Filter by user, action, object…" aria-label="Filter audit entries" />
	<button type="button" onclick={() => invalidate('remora:audit')}>Refresh</button>
	<a class="button" href={exportHref} download title="Every entry that matches the filters, from the whole log (not only the newest ones shown), as a CSV file. The download is recorded in the log.">Download CSV</a>
</div>

<div class="filters" role="group" aria-label="Filters">
	<label>Who
		<select bind:value={user}>
			<option value="">Anyone</option>
			{#each users as [id, name] (id)}<option value={id}>{name}</option>{/each}
		</select>
	</label>
	<label>Server
		<select bind:value={server}>
			<option value="">All</option>
			<option value={NO_SERVER}>{primaryName} and Remora's own settings</option>
			{#each others as s (s.id)}<option value={s.id}>{s.name}</option>{/each}
		</select>
	</label>
	<label>Outcome
		<select bind:value={outcome}>
			<option value="">Any</option>
			{#each OUTCOMES as o (o)}<option value={o}>{o}</option>{/each}
		</select>
	</label>
	<label>From <input type="date" bind:value={fromDate} max={toDate || undefined} /></label>
	<label>To <input type="date" bind:value={toDate} min={fromDate || undefined} /></label>
	{#if active}<button type="button" class="clear" onclick={clear}>Clear filters</button>{/if}
	{#if active}<span class="muted small">{entries.length} of the newest {data.entries.length} shown match; the download searches the whole log.</span>{/if}
</div>

{#if data.status.error}
	<p class="notice error" role="alert">The audit log can't be written ({data.status.error}), so changes are refused until it can.</p>
{:else if data.status.durable}
	<p class="notice muted">Kept in <span class="mono">{data.status.path}</span>, which survives restarts. The newest {data.entries.length} entries are shown.</p>
{:else}
	<p class="notice muted">Not kept across restarts: REMORA_AUDIT_FILE is not set, so entries live in memory and the server log only.</p>
{/if}

<div class="panel table">
	<div class="row head" role="row"><span>When</span><span>Who</span><span>Action</span><span>Object</span><span>Outcome</span></div>
	{#each entries as e, i (`${e.at}-${i}`)}
		<div class="row" role="row">
			<span title={new Date(e.at).toLocaleString()}>{formatRelative(Date.parse(e.at))}</span>
			<span class="ellipsis" title={e.user.id}>{e.user.name}</span>
			<span class="ellipsis" title={e.method}>{e.action}</span>
			<span class="ellipsis" title={e.server ? `${e.target} (server ${e.server})` : e.target}>{#if e.server}<span class="badge info" title="The TrueNAS server this was done on">{e.server}</span> {/if}{e.target}{#if e.jobId !== undefined}<span class="muted small"> · job {e.jobId}</span>{/if}</span>
			<span class="outcome">
				<span class="badge {tone(e.outcome)}">{e.outcome}</span>
				{#if e.error}<span class="muted small ellipsis" title={e.error}>{e.error}</span>{/if}
			</span>
		</div>
	{:else}
		<div class="empty">{active ? 'No entries match.' : 'No changes recorded yet.'}</div>
	{/each}
</div>

<style>
	.top {
		display: flex;
		align-items: center;
		gap: 1rem;
		flex-wrap: wrap;
		margin-bottom: 1rem;
	}
	.top h1 {
		margin: 0;
	}
	.top input {
		width: min(320px, 100%);
	}
	.top button,
	.top .button {
		font: inherit;
		padding: 0.3rem 0.8rem;
		border-radius: 6px;
		border: 1px solid var(--border);
		background: var(--panel);
		color: inherit;
		cursor: pointer;
		text-decoration: none;
	}
	.filters {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: 0.7rem 1rem;
		margin-bottom: 0.9rem;
	}
	.filters label {
		display: grid;
		gap: 0.2rem;
		font-size: 0.78rem;
		color: var(--muted);
	}
	.clear {
		font: inherit;
		padding: 0.3rem 0.8rem;
		border-radius: 6px;
		border: 1px solid var(--border);
		background: var(--panel);
		color: inherit;
		cursor: pointer;
	}
	.notice {
		margin: -0.4rem 0 0.8rem;
		font-size: 0.85rem;
	}
	.error {
		color: var(--bad);
	}
	.table {
		padding: 0;
		overflow-x: auto;
	}
	.row {
		display: grid;
		grid-template-columns: 90px minmax(90px, 0.8fr) minmax(130px, 1fr) minmax(200px, 2.2fr) minmax(150px, 1.4fr);
		gap: 0.75rem;
		align-items: center;
		padding: 0.5rem 1rem;
		border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
		min-width: 760px;
	}
	.row:last-child {
		border-bottom: none;
	}
	.row:not(.head):hover {
		background: var(--panel-2);
	}
	.head {
		font-size: 0.75rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--muted);
		border-bottom: 1px solid var(--border);
	}
	.ellipsis {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.outcome {
		display: flex;
		gap: 0.4rem;
		align-items: baseline;
		min-width: 0;
	}
	.small {
		font-size: 0.82rem;
	}
</style>
