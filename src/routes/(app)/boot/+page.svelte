<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { bootNotes, type BootEnv } from '#lib/boot.ts';
	import BootDialog from '#lib/components/BootDialog.svelte';
	import { formatBytes, formatDateTime, formatRelative } from '#lib/format.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import { getViewer } from '#lib/viewer.ts';
	import { postJson } from '#lib/write.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const live = getLive();
	const viewer = getViewer();
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);
	const b = $derived(data.boot);
	const envs = $derived(b.environments);
	const notes = $derived(bootNotes(envs));
	let dialog = $state<{ mode: 'activate' | 'destroy' | 'clone'; env: BootEnv } | null>(null);
	let note = $state<string | null>(null);
	let failure = $state<string | null>(null);
	let loading = $state(false);
	let working = $state<string | null>(null);

	async function refresh(): Promise<void> {
		loading = true;
		await invalidateAll();
		loading = false;
	}
	async function done(text: string): Promise<void> {
		dialog = null;
		failure = null;
		note = text;
		await refresh();
	}
	async function toggleKeep(e: BootEnv): Promise<void> {
		working = e.name;
		note = failure = null;
		const r = await postJson('/api/boot', { action: 'boot-keep', name: e.name, value: !e.keep });
		working = null;
		if (!r.ok) {
			failure = r.message;
			return;
		}
		note = e.keep ? `${e.name} is no longer kept: TrueNAS may delete it when an update needs space.` : `${e.name} is kept: TrueNAS will not delete it to make room.`;
		await refresh();
	}
	const canDelete = (e: BootEnv): boolean => !e.active && !e.activated && !e.keep;
</script>

<header class="page-head">
	<div>
		<h1>Boot environments</h1>
		<p class="muted small">
			TrueNAS keeps a copy of the system for each update, so a bad update can be undone by booting an older one. Admins can keep one safe from clean-up, choose which one the next boot uses, delete old ones and clone one as a safe point. Remora never restarts the server.
		</p>
	</div>
	<div class="actions">
		<span class="muted small">Read {formatRelative(b.readAt)}</span>
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

{#if b.problems.length}<p class="panel error" role="alert">{b.problems.join(' ')}</p>{/if}
{#if note}<p class="panel note ok" role="status">{note}</p>{/if}
{#if failure}<p class="panel error" role="alert">{failure}</p>{/if}
{#each notes as n (n.text)}<p class="panel note {n.level}" role="status">{n.text}</p>{/each}

<section class="panel" aria-label="Boot environments">
	{#if envs.length}
		<div class="wrap">
			<table>
				<thead>
					<tr><th>Name</th><th>State</th><th>Created</th><th class="num">Size</th>{#if canWrite}<th>Actions</th>{/if}</tr>
				</thead>
				<tbody>
					{#each envs as e (e.name)}
						<tr>
							<td>
								<strong>{e.name}</strong>
								{#if e.dataset}<div class="muted small mono">{e.dataset}</div>{/if}
							</td>
							<td>
								<span class="badges">
									{#if e.active}<span class="badge ok">Running now</span>{/if}
									{#if e.activated}<span class="badge info">Next boot</span>{/if}
									{#if e.keep}<span class="badge">Kept</span>{/if}
								</span>
							</td>
							<td title={formatDateTime(e.created)}>{e.created ? formatRelative(e.created) : '–'}</td>
							<td class="num">{formatBytes(e.usedBytes)}</td>
							{#if canWrite}
								<td>
									<span class="acts">
										<button type="button" class="link" disabled={working === e.name} onclick={() => toggleKeep(e)}>{e.keep ? 'Stop keeping' : 'Keep'}</button>
										<button type="button" class="link" disabled={e.activated || !e.canActivate} title={e.activated ? 'The next boot already uses it.' : !e.canActivate ? 'TrueNAS says it can not be used for a boot.' : ''} onclick={() => ((dialog = { mode: 'activate', env: e }), (note = failure = null))}>Use next boot…</button>
										<button type="button" class="link" onclick={() => ((dialog = { mode: 'clone', env: e }), (note = failure = null))}>Clone…</button>
										<button type="button" class="link" disabled={!canDelete(e)} title={e.active ? 'It is running now.' : e.activated ? 'The next boot uses it.' : e.keep ? 'Stop keeping it first.' : ''} onclick={() => ((dialog = { mode: 'destroy', env: e }), (note = failure = null))}>Delete…</button>
									</span>
								</td>
							{/if}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{:else if !b.problems.length}
		<p class="muted small">TrueNAS lists no boot environments.</p>
	{/if}
</section>

{#if dialog}
	<BootDialog mode={dialog.mode} env={dialog.env} taken={envs.map((e) => e.name)} onclose={() => (dialog = null)} ondone={done} />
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
	.mono {
		font-family: var(--mono, monospace);
	}
	.wrap {
		overflow-x: auto;
	}
	table {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.9rem;
	}
	th,
	td {
		text-align: left;
		padding: 0.45rem 0.6rem;
		border-bottom: 1px solid var(--border);
		vertical-align: top;
	}
	th {
		color: var(--muted);
		font-weight: 500;
		font-size: 0.8rem;
	}
	.num {
		text-align: right;
		white-space: nowrap;
	}
	.badges,
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem 0.8rem;
	}
	.badge {
		padding: 0.1rem 0.55rem;
		border-radius: 999px;
		border: 1px solid var(--border);
		font-size: 0.78rem;
	}
	.badge.ok {
		color: var(--ok, #2a7);
		border-color: currentColor;
	}
	.badge.info {
		color: var(--accent, #38c);
		border-color: currentColor;
	}
	.link {
		background: none;
		border: 0;
		padding: 0;
		color: var(--accent, #38c);
		cursor: pointer;
		font: inherit;
		font-size: 0.85rem;
	}
	.link:disabled {
		opacity: 0.45;
		cursor: default;
	}
	.note.warn {
		border-left: 3px solid var(--warn, #b80);
	}
	.note.info {
		border-left: 3px solid var(--accent, #38c);
	}
	.error {
		color: var(--bad);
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
	button.link {
		border: 0;
		background: none;
		padding: 0;
	}
	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
</style>
