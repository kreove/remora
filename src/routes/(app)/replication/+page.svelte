<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { formatBytes, formatDateTime, formatRelative } from '#lib/format.ts';
	import { href } from '#lib/href.ts';
	import { route } from '#lib/replication.ts';
	import { taskStateTone } from '#lib/snapshots.ts';
	import ReplicateDialog from '#lib/components/ReplicateDialog.svelte';
	import PullDialog from '#lib/components/PullDialog.svelte';
	import ReplicationEditDialog from '#lib/components/ReplicationEditDialog.svelte';
	import ReplicationDeleteDialog from '#lib/components/ReplicationDeleteDialog.svelte';
	import ReplicationRestoreDialog from '#lib/components/ReplicationRestoreDialog.svelte';
	import { restoreSourceProblem } from '#lib/replication-restore.ts';
	import type { ReplicationTask } from '#lib/replication.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import { getViewer } from '#lib/viewer.ts';
	import { postJson } from '#lib/write.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const live = getLive();
	const viewer = getViewer();
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);
	let replicating = $state(false);
	let pulling = $state(false);
	// Edit and delete open their own dialogs; the server checks the task again.
	let editing = $state<ReplicationTask | null>(null);
	let deleting = $state<ReplicationTask | null>(null);
	let restoring = $state<ReplicationTask | null>(null);
	async function afterChange(text: string): Promise<void> {
		editing = null;
		deleting = null;
		restoring = null;
		actionNote = { tone: 'ok', text };
		await invalidateAll();
	}

	// Run now, switch on, switch off: one task at a time, after a confirmation. The server reads the task again and refuses what no longer fits.
	type Ask = { id: number; name: string; action: 'replication-run' | 'replication-enable' | 'replication-disable' };
	let ask = $state<Ask | null>(null);
	let acting = $state(false);
	let actionNote = $state<{ tone: 'ok' | 'bad'; text: string } | null>(null);
	const ASK_TEXT = {
		'replication-run': (n: string) => `Run ${n} now?`,
		'replication-enable': (n: string) => `Switch ${n} on?`,
		'replication-disable': (n: string) => `Switch ${n} off? It then no longer runs by itself.`
	};

	async function act() {
		if (!ask) return;
		acting = true;
		actionNote = null;
		const result = await postJson<{ jobId: number | null }>('/api/replication', { action: ask.action, id: ask.id });
		acting = false;
		const was = ask;
		ask = null;
		if (!result.ok) {
			actionNote = { tone: 'bad', text: result.message };
			return;
		}
		actionNote = { tone: 'ok', text: was.action === 'replication-run' ? `Started ${was.name}.` : `${was.name} is switched ${was.action === 'replication-enable' ? 'on' : 'off'}.` };
		await invalidateAll();
	}
	const r = $derived(data.replication);
	let loading = $state(false);
	let open = $state<Record<number, boolean>>({});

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
		const t = setInterval(() => void invalidateAll(), 30_000);
		return () => clearInterval(t);
	});

	const running = $derived(r?.tasks?.filter((t) => t.run !== null).length ?? 0);
</script>

<header class="page-head">
	<div>
		<h1>Replication</h1>
		<p class="muted small">
			The replication tasks that copy snapshots to or from another dataset or server: where each goes, what triggers it, and how its last run ended. Admins can set up a push to, or a pull from, another server Remora knows, restore from a push, run a task now, switch it on or off, edit it and delete it; other changes are made in TrueNAS. The snapshots themselves are on the
			<a href={href('/snapshots')}>Snapshots</a> page.
		</p>
	</div>
	<div class="actions">
		{#if canWrite && data.targets.length}
			<button type="button" onclick={() => (replicating = true)}>Replicate to another server…</button>
			<button type="button" onclick={() => (pulling = true)}>Pull from another server…</button>
		{/if}
		{#if r}<span class="muted small" title={formatDateTime(r.readAt)}>Read {formatRelative(r.readAt)}</span>{/if}
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

{#if replicating}
	<ReplicateDialog
		sourceName=""
		targets={data.targets}
		ondone={() => void invalidateAll()}
		onclose={() => {
			replicating = false;
			void invalidateAll();
		}}
	/>
{/if}

{#if pulling}
	<PullDialog
		servers={data.targets}
		ondone={() => void invalidateAll()}
		onclose={() => {
			pulling = false;
			void invalidateAll();
		}}
	/>
{/if}

{#if editing}
	<ReplicationEditDialog task={editing} others={(r?.tasks ?? []).filter((x) => x.id !== editing?.id).map((x) => x.name)} onclose={() => (editing = null)} ondone={afterChange} />
{/if}
{#if deleting}
	<ReplicationDeleteDialog task={deleting} onclose={() => (deleting = null)} ondone={afterChange} />
{/if}
{#if restoring}
	<ReplicationRestoreDialog task={restoring} others={(r?.tasks ?? []).map((x) => x.name)} onclose={() => (restoring = null)} ondone={afterChange} />
{/if}
{#if actionNote}<p class="panel note {actionNote.tone === 'bad' ? 'bad' : 'ok'}" role={actionNote.tone === 'bad' ? 'alert' : 'status'}>{actionNote.text}</p>{/if}

{#if data.problem}<p class="panel error" role="alert">Could not read the replication tasks: {data.problem}</p>{/if}

{#if r}
	{#each r.problems as p (p)}<p class="panel error" role="alert">{p}</p>{/each}
	{#each r.notes as n (n.text)}<p class="panel note {n.tone}" role={n.tone === 'bad' ? 'alert' : 'status'}>{n.text}</p>{/each}

	{#if r.tasks === null}
		<p class="muted">The replication tasks could not be read.</p>
	{:else if r.tasks.length === 0}
		<section class="panel block">
			<p class="muted">No replication task is set up on this server, so nothing is copied elsewhere. Snapshots on this server are the only copy of the data they hold.</p>
		</section>
	{:else}
		<p class="muted small">
			{r.tasks.length} task{r.tasks.length === 1 ? '' : 's'}{running ? `, ${running} running` : ''}{r.config?.maxParallel ? `; at most ${r.config.maxParallel} run at once` : ''}.
		</p>
		<section class="panel block" aria-label="Replication tasks">
			<div class="table-wrap">
				<table>
					<thead>
						<tr><th></th><th>Name</th><th>Route</th><th>Runs</th><th>Last run</th></tr>
					</thead>
					<tbody>
						{#each r.tasks as t (t.id)}
							<tr class:off={!t.enabled}>
								<td class="chev">
									<button type="button" class="link" aria-expanded={!!open[t.id]} aria-label={`${open[t.id] ? 'Hide' : 'Show'} the details of ${t.name}`} onclick={() => (open[t.id] = !open[t.id])}>{open[t.id] ? '▾' : '▸'}</button>
								</td>
								<td>
									<strong>{t.name}</strong>
									<div class="muted small">{t.direction === 'PUSH' ? 'sends' : 'receives'} over {t.transport === 'LOCAL' ? 'this server' : t.transport}{t.enabled ? '' : ' · switched off'}</div>
									{#if canWrite}
										{#if ask && ask.id === t.id}
											<div class="ask" role="group" aria-label="Confirm">
												<span class="small">{ASK_TEXT[ask.action](t.name)}</span>
												<button type="button" class="primary" onclick={act} disabled={acting}>{acting ? 'Working…' : 'Yes'}</button>
												<button type="button" onclick={() => (ask = null)} disabled={acting}>Cancel</button>
											</div>
										{:else}
											<div class="row-actions">
												{#if t.enabled}
													<button type="button" class="link" disabled={t.run !== null || t.allowFromScratch} title={t.allowFromScratch ? 'This task may start over from scratch: run it in TrueNAS' : ''} onclick={() => ((ask = { id: t.id, name: t.name, action: 'replication-run' }), (actionNote = null))}>Run now</button>
													<button type="button" class="link" disabled={t.run !== null} onclick={() => ((ask = { id: t.id, name: t.name, action: 'replication-disable' }), (actionNote = null))}>Switch off</button>
												{:else}
													<button type="button" class="link" onclick={() => ((ask = { id: t.id, name: t.name, action: 'replication-enable' }), (actionNote = null))}>Switch on</button>
												{/if}
												<button type="button" class="link" disabled={t.run !== null} onclick={() => ((editing = t), (actionNote = null))}>Edit…</button>
												{#if t.direction === 'PUSH'}
													{@const why = restoreSourceProblem(t)}
													<button type="button" class="link" disabled={why !== null} title={why ?? 'Copy what this task sent back to this server, into a new dataset'} onclick={() => ((restoring = t), (actionNote = null))}>Restore…</button>
												{/if}
												<button type="button" class="link" disabled={t.run !== null} onclick={() => ((deleting = t), (actionNote = null))}>Delete…</button>
											</div>
										{/if}
									{/if}
								</td>
								<td class="mono small">{route(t)}</td>
								<td class="small">{t.trigger}</td>
								<td>
									{#if t.run}
										<span class="badge info">{t.run.state.toLowerCase()}{t.run.percent !== null ? ` ${Math.round(t.run.percent)}%` : ''}</span>
									{:else}
										<span class="badge {taskStateTone(t.state.state)}">{t.state.state.toLowerCase()}</span>
									{/if}
									{#if t.state.at !== null}<div class="muted small" title={formatDateTime(t.state.at)}>{formatRelative(t.state.at)}</div>{/if}
								</td>
							</tr>
							{#if open[t.id]}
								<tr class="detail">
									<td></td>
									<td colspan="4">
										<dl>
											{#if t.peer.host}<dt>Remote</dt><dd class="mono">{t.peer.username ? `${t.peer.username}@` : ''}{t.peer.host}{t.peer.port ? `:${t.peer.port}` : ''}{t.peer.credential ? ` (connection “${t.peer.credential}”)` : ''}</dd>{/if}
											<dt>Sources</dt><dd class="mono small">{t.sourceDatasets.join(', ') || '–'}{t.recursive ? ' and everything below' : ''}</dd>
											{#if t.exclude.length}<dt>Excluded</dt><dd class="mono small">{t.exclude.join(', ')}</dd>{/if}
											<dt>Target</dt><dd class="mono small">{t.targetDataset || '–'}</dd>
											<dt>Snapshots sent</dt>
											<dd class="small">
												{#if t.nameRegex}names matching <span class="mono">{t.nameRegex}</span>
												{:else if t.namingSchemas.length}naming <span class="mono">{t.namingSchemas.join(', ')}</span>
												{:else}all of them{/if}
											</dd>
											{#if t.snapshotTasks.length}
												<dt>Bound to</dt>
												<dd class="small">{t.snapshotTasks.map((s) => `${s.dataset}${s.enabled ? '' : ' (off)'}`).join(', ')}</dd>
											{/if}
											<dt>Old snapshots on the target</dt><dd class="small">{t.retention}</dd>
											<dt>Options</dt>
											<dd class="small">
												{[
													t.properties ? 'sends dataset properties' : '',
													t.fullReplication ? 'full replication stream' : '',
													`target read-only: ${t.readonly.toLowerCase()}`,
													t.encrypted ? 'encrypted on the target' : '',
													t.compression ? `${t.compression} compression` : '',
													t.speedLimit ? `limited to ${formatBytes(t.speedLimit)}/s` : '',
													t.holdPending ? 'holds snapshots it has not sent yet' : '',
													t.allowFromScratch ? 'may start over from scratch' : '',
													`${t.retries} retries`
												].filter(Boolean).join(' · ')}
											</dd>
											{#if t.state.lastSnapshot}<dt>Last snapshot sent</dt><dd class="mono small">{t.state.lastSnapshot}</dd>{/if}
											{#if t.state.error}<dt>Error</dt><dd class="small bad-text">{t.state.error}</dd>{/if}
											{#if t.run?.description}<dt>Now</dt><dd class="small">{t.run.description}</dd>{/if}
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
	.row-actions,
	.ask {
		display: flex;
		gap: 0.6rem;
		align-items: center;
		flex-wrap: wrap;
		margin-top: 0.25rem;
	}
	.row-actions .link {
		color: var(--accent);
		padding-left: 0;
		text-decoration: underline;
	}
	.row-actions .link:disabled {
		color: var(--muted);
		text-decoration: none;
		cursor: default;
	}
	.ask .primary {
		background: var(--accent);
		border-color: var(--accent);
		color: #fff;
	}
	.note.ok {
		border-left: 3px solid var(--ok, #2a7);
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
	.detail td {
		background: var(--surface-2, transparent);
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
