<script lang="ts">
	import { invalidate } from '$app/navigation';
	import { formatRelative } from '#lib/format.ts';
	import type { Tone } from '#lib/status.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let filter = $state('');

	const entries = $derived.by(() => {
		const q = filter.trim().toLowerCase();
		if (!q) return data.entries;
		return data.entries.filter((e) => `${e.user.name} ${e.action} ${e.target} ${e.outcome} ${e.method} ${e.server ?? ''}`.toLowerCase().includes(q));
	});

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
	<input type="search" bind:value={filter} placeholder="Filter by user, action, object…" aria-label="Filter audit entries" />
	<button type="button" onclick={() => invalidate('remora:audit')}>Refresh</button>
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
		<div class="empty">{filter ? 'No entries match.' : 'No changes recorded yet.'}</div>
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
	.top button {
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
