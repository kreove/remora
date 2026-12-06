<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { formatDateTime, formatRelative } from '#lib/format.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let loading = $state(false);

	async function refresh(): Promise<void> {
		loading = true;
		try {
			await invalidateAll();
		} finally {
			loading = false;
		}
	}

	const system = $derived(data.system);
</script>

<header class="page-head">
	<div>
		<h1>System</h1>
		<p class="muted small">Which services run on the server and whether TrueNAS has an update. Read from the server; nothing here changes anything.</p>
	</div>
	<div class="actions">
		{#if system}<span class="muted small" title={formatDateTime(system.readAt)}>Read {formatRelative(system.readAt)}</span>{/if}
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

{#if data.problem}
	<p class="panel error" role="alert">Could not read the system: {data.problem}</p>
{/if}

{#if system}
	{#each system.problems as p (p)}<p class="panel error" role="alert">{p}</p>{/each}

	{#if system.notes.length}
		<ul class="panel notes" aria-label="Worth a look">
			{#each system.notes as n (n.text)}<li class={n.tone}>{n.text}</li>{/each}
		</ul>
	{/if}

	<section class="panel block" aria-label="Services">
		<h2>Services</h2>
		<div class="scroll">
			<table>
				<thead><tr><th>Service</th><th>State</th><th>Starts at boot</th><th>Shares that need it</th><th></th></tr></thead>
				<tbody>
					{#each system.services as s (s.name)}
						<tr>
							<td>{s.label}{#if s.label !== s.name} <span class="muted small mono rawname">{s.name}</span>{/if}</td>
							<td><span class="badge {s.tone || ''}">{s.running ? 'Running' : s.state === 'STOPPED' ? 'Stopped' : s.state}</span></td>
							<td>{s.atBoot ? 'Yes' : 'No'}</td>
							<td class="num">{s.sharesUsing || '–'}</td>
							<td class="muted small">{s.note ?? ''}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		{#if system.nfsClients !== null}<p class="muted small">{system.nfsClients} NFS client{system.nfsClients === 1 ? ' is' : 's are'} connected right now.</p>{/if}
	</section>

	<section class="panel block" aria-label="Updates">
		<h2>Updates</h2>
		{#if system.update}
			<dl>
				<dt>Installed</dt>
				<dd>{system.version ?? '–'}</dd>
				<dt>Update</dt>
				<dd>{#if system.update.newVersion}<strong>{system.update.newVersion}</strong> is available{:else if system.update.error}could not be checked{:else}none: this version is current{/if}</dd>
				<dt>Update train</dt>
				<dd class="mono">{system.update.train ?? '–'}{system.update.profile ? ` · ${system.update.profile}` : ''}</dd>
				<dt>Checks by itself</dt>
				<dd>{system.update.checksAutomatically === null ? '–' : system.update.checksAutomatically ? 'Yes' : 'No'}</dd>
			</dl>
			<p class="muted small">Remora only reads the update status. Installing an update is done in TrueNAS.</p>
		{:else}
			<p class="muted">TrueNAS did not report its update status.</p>
		{/if}
	</section>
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
	.notes {
		list-style: none;
		margin: 0 0 1rem;
		padding: 0.7rem 1rem;
		display: grid;
		gap: 0.3rem;
	}
	.notes .bad {
		color: var(--bad);
	}
	.notes .warn {
		color: var(--warn);
	}
	.block {
		margin-bottom: 1.1rem;
		display: grid;
		gap: 0.7rem;
	}
	.block h2 {
		margin: 0;
	}
	.block p {
		margin: 0;
	}
	.scroll {
		overflow-x: auto;
	}
	table {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.88rem;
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
		padding: 0.4rem 0.5rem;
		border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
	}
	td.num {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.rawname {
		margin-left: 0.4rem;
	}
	dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.3rem 1.2rem;
		margin: 0;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
	}
</style>
