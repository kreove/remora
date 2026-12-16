<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { formatDateTime, formatRelative } from '#lib/format.ts';
	import { href } from '#lib/href.ts';
	import { jobTone, type SyncTask } from '#lib/sync-tasks.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const t = $derived(data.tasks);
	let loading = $state(false);
	let open = $state<Record<string, boolean>>({});

	async function refresh(): Promise<void> {
		loading = true;
		try {
			await invalidateAll();
		} finally {
			loading = false;
		}
	}
	// A run changes state on its own: look again every half minute while the page is open.
	$effect(() => {
		const timer = setInterval(() => void invalidateAll(), 30_000);
		return () => clearInterval(timer);
	});

	const key = (task: SyncTask) => `${task.kind}:${task.id}`;
</script>

{#snippet section(title: string, empty: string, tasks: SyncTask[] | null, unread: string)}
	<h2>{title}</h2>
	{#if tasks === null}
		<p class="muted">{unread}</p>
	{:else if tasks.length === 0}
		<section class="panel block"><p class="muted">{empty}</p></section>
	{:else}
		<section class="panel block" aria-label={title}>
			<div class="table-wrap">
				<table>
					<thead>
						<tr><th></th><th>Name</th><th>Folder and the other end</th><th>Runs</th><th>Last run</th></tr>
					</thead>
					<tbody>
						{#each tasks as task (key(task))}
							<tr class:off={!task.enabled}>
								<td class="chev">
									<button type="button" class="link" aria-expanded={!!open[key(task)]} aria-label={`${open[key(task)] ? 'Hide' : 'Show'} the details of ${task.name}`} onclick={() => (open[key(task)] = !open[key(task)])}>{open[key(task)] ? '▾' : '▸'}</button>
								</td>
								<td>
									<strong>{task.name}</strong>
									<div class="muted small">{task.direction === 'PUSH' ? 'sends' : 'fetches'}{task.enabled ? '' : ' · switched off'}{task.locked ? ' · dataset locked' : ''}</div>
								</td>
								<td class="mono small">
									{task.direction === 'PUSH' ? `${task.path} → ${task.remote}` : `${task.remote} → ${task.path}`}
								</td>
								<td class="small">{task.schedule}</td>
								<td>
									{#if task.job}
										<span class="badge {jobTone(task.job.state)}">{task.job.state.toLowerCase()}{task.job.state === 'RUNNING' && task.job.percent !== null ? ` ${Math.round(task.job.percent)}%` : ''}</span>
										{@const at = task.job.finishedAt ?? task.job.startedAt}
										{#if at !== null}<div class="muted small" title={formatDateTime(at)}>{formatRelative(at)}</div>{/if}
									{:else}
										<span class="muted small">never run</span>
									{/if}
								</td>
							</tr>
							{#if open[key(task)]}
								<tr class="detail">
									<td></td>
									<td colspan="4">
										<dl>
											<dt>Folder</dt><dd class="mono small">{task.path || '–'}</dd>
											<dt>Other end</dt><dd class="mono small">{task.remote}</dd>
											<dt>{task.kind === 'cloud' ? 'Mode' : 'Method'}</dt><dd class="small">{task.mode}</dd>
											{#if task.options.length}<dt>Options</dt><dd class="small">{task.options.join(' · ')}</dd>{/if}
											{#if task.job?.description}<dt>Now</dt><dd class="small">{task.job.description}</dd>{/if}
											{#if task.job?.error}<dt>Error</dt><dd class="small bad-text">{task.job.error}</dd>{/if}
										</dl>
									</td>
								</tr>
							{/if}
						{/each}
					</tbody>
				</table>
			</div>
		</section>
	{/if}
{/snippet}

<header class="page-head">
	<div>
		<h1>Cloud sync and rsync</h1>
		<p class="muted small">
			The tasks that copy a folder to or from a cloud storage account (cloud sync) or another host (rsync): where each goes, when it runs, and how its last run ended. Read-only for now, and no login,
			key or script is ever read. Copies to another TrueNAS server are on the <a href={href('/replication')}>Replication</a> page.
		</p>
	</div>
	<div class="actions">
		{#if t}<span class="muted small" title={formatDateTime(t.readAt)}>Read {formatRelative(t.readAt)}</span>{/if}
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

{#if data.problem}<p class="panel error" role="alert">Could not read the tasks: {data.problem}</p>{/if}

{#if t}
	{#each t.problems as p (p)}<p class="panel error" role="alert">{p}</p>{/each}
	{#each t.notes as n (n.text)}<p class="panel note {n.tone}" role={n.tone === 'bad' ? 'alert' : 'status'}>{n.text}</p>{/each}
	{@render section('Cloud sync', 'No cloud sync task is set up on this server.', t.cloud, 'The cloud sync tasks could not be read.')}
	{@render section('Rsync', 'No rsync task is set up on this server.', t.rsync, 'The rsync tasks could not be read.')}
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
		max-width: 68ch;
	}
	h2 {
		margin: 1.2rem 0 0.4rem;
		font-size: 1.05rem;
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
	.note.warn {
		border-left: 3px solid var(--warn, #b80);
	}
	.note.bad {
		border-left: 3px solid var(--bad, #c00);
	}
	.table-wrap {
		overflow-x: auto;
	}
	.chev {
		width: 1.6rem;
	}
	.link {
		background: none;
		border: 0;
		cursor: pointer;
		padding: 0.1rem 0.3rem;
		color: inherit;
	}
	tr.off td {
		opacity: 0.65;
	}
	dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.25rem 1.2rem;
		margin: 0.4rem 0;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
	}
	.bad-text {
		color: var(--bad, #c00);
	}
</style>
