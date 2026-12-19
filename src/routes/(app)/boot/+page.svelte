<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { bootNotes, type BootEnv } from '#lib/boot.ts';
	import BootDialog from '#lib/components/BootDialog.svelte';
	import { formatBytes, formatDateTime, formatDuration, formatPercent, formatRelative } from '#lib/format.ts';
	import { leaves, scanText } from '#lib/zfs.ts';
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
	const pool = $derived(b.pool);
	const poolDisks = $derived(pool ? leaves(pool.groups.flatMap((g) => g.vdevs)) : []);
	const used = $derived(pool?.size ? (pool.allocated ?? 0) / pool.size : 0);
	const poolTone = $derived(!pool ? 'warn' : pool.status !== 'ONLINE' ? 'bad' : !pool.healthy || pool.warning ? 'warn' : 'ok');
	const scanning = $derived(pool?.scan?.state === 'SCANNING');
	let scrubAsk = $state(false);
	let scrubBusy = $state(false);

	// While the scrub runs, keep its progress current.
	$effect(() => {
		if (!scanning) return;
		const timer = setInterval(() => void refresh(), 15_000);
		return () => clearInterval(timer);
	});

	async function startScrub(): Promise<void> {
		scrubBusy = true;
		note = failure = null;
		const r = await postJson('/api/boot/scrub', {});
		scrubBusy = false;
		scrubAsk = false;
		if (!r.ok) {
			failure = r.message;
			return;
		}
		note = 'A scrub of the boot pool was started. It reads the whole pool once; the progress shows here.';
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

{#if pool}
	<section class="panel" aria-label="Boot pool">
		<div class="head">
			<h2>Boot pool <span class="mono">{pool.name}</span></h2>
			<span class="badge {poolTone}">{pool.status}{pool.status === 'ONLINE' && !pool.healthy ? ', not healthy' : ''}</span>
			{#if scanning}<span class="badge info">scrub {pool.scan?.percentage !== null && pool.scan?.percentage !== undefined ? `${pool.scan.percentage.toFixed(0)}%` : 'running'}</span>{/if}
			<span class="spacer"></span>
			<span class="muted num">{formatBytes(pool.allocated)} of {formatBytes(pool.size)} used · {formatBytes(pool.free)} free</span>
		</div>
		<div class="bar {used >= 0.9 ? 'bad' : used >= 0.8 ? 'warn' : ''}" role="img" aria-label="{formatPercent(used * 100, 0)} full"><span style:width="{used * 100}%"></span></div>
		{#if pool.notes.length}
			<ul class="notes" aria-label="Worth a look">
				{#each pool.notes as n (n.text)}
					<li><span class="badge {n.tone}">{n.tone === 'bad' ? 'Problem' : n.tone === 'warn' ? 'Look at' : 'Note'}</span> <span>{n.text}</span></li>
				{/each}
			</ul>
		{:else}
			<p class="small ok-text">Nothing stands out: healthy, no errors.</p>
		{/if}
		<dl>
			<dt>Last scan</dt>
			<dd>
				{scanText(pool.scan)}
				{#if scanning && pool.scan?.secondsLeft && (pool.scan.percentage ?? 0) >= 1 && pool.scan.secondsLeft < 30 * 86400}· about {formatDuration(pool.scan.secondsLeft)} left{/if}
				{#if pool.scan?.endedAt}<span class="muted">({formatDateTime(pool.scan.endedAt)}{pool.scan.state === 'FINISHED' && pool.scan.bytesProcessed ? `, ${formatBytes(pool.scan.bytesProcessed)} checked` : ''})</span>{/if}
			</dd>
			{#if pool.fragmentation !== null}<dt>Fragmentation</dt><dd>{pool.fragmentation}%</dd>{/if}
		</dl>
		{#if scanning && pool.scan?.percentage !== null && pool.scan?.percentage !== undefined}
			<div class="bar slim" role="img" aria-label="{pool.scan.percentage.toFixed(0)}% scanned"><span style:width="{pool.scan.percentage}%"></span></div>
		{/if}
		<div class="wrap">
			<table>
				<thead>
					<tr><th>Disk</th><th>Model</th><th>Type</th><th class="num">Size</th><th class="num">Temp</th><th>State</th><th class="num">Errors (read / write / checksum)</th></tr>
				</thead>
				<tbody>
					{#each poolDisks as d (d.guid || d.name)}
						{@const bad = d.readErrors + d.writeErrors + d.checksumErrors > 0}
						<tr>
							<td class="mono">{d.disk?.name ?? d.device ?? d.name}</td>
							<td>{d.disk?.model ?? '–'}</td>
							<td>{d.disk?.type ?? '–'}</td>
							<td class="num">{formatBytes(d.disk?.size ?? null)}</td>
							<td class="num">{d.disk?.temperature !== null && d.disk?.temperature !== undefined ? `${d.disk.temperature} °C` : '–'}</td>
							<td><span class="badge {d.status === 'ONLINE' ? 'ok' : 'bad'}">{d.status}</span></td>
							<td class="num" class:errtext={bad}>{d.readErrors} / {d.writeErrors} / {d.checksumErrors}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		{#if canWrite}
			{#if scrubAsk}
				<div class="ask" role="alertdialog" aria-label="Start a scrub of the boot pool">
					<span>Start a scrub of the boot pool? It reads the whole pool once to check it for errors and can't be stopped from here.</span>
					<button type="button" onclick={startScrub} disabled={scrubBusy}>{scrubBusy ? 'Starting…' : 'Yes, start it'}</button>
					<button type="button" onclick={() => (scrubAsk = false)} disabled={scrubBusy}>Cancel</button>
				</div>
			{:else}
				<div class="buttons">
					<button type="button" onclick={() => (scrubAsk = true)} disabled={scanning || (pool.status !== 'ONLINE' && pool.status !== 'DEGRADED')} title={scanning ? 'A scan is already running.' : ''}>Start scrub…</button>
				</div>
			{/if}
		{/if}
	</section>
{/if}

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
	.panel + .panel {
		margin-top: 0.8rem;
	}
	.head {
		display: flex;
		align-items: center;
		gap: 0.7rem;
		margin-bottom: 0.6rem;
		flex-wrap: wrap;
	}
	.head h2 {
		margin: 0;
		font-size: 1.05rem;
	}
	.spacer {
		flex: 1;
	}
	.bar {
		height: 8px;
		border-radius: 4px;
		background: var(--panel-2);
		overflow: hidden;
		margin-bottom: 0.7rem;
	}
	.bar.slim {
		height: 4px;
	}
	.bar span {
		display: block;
		height: 100%;
		background: var(--accent, #38c);
	}
	.bar.warn span {
		background: var(--warn, #b80);
	}
	.bar.bad span {
		background: var(--bad, #c00);
	}
	.notes {
		list-style: none;
		margin: 0 0 0.7rem;
		padding: 0;
		display: grid;
		gap: 0.3rem;
		font-size: 0.88rem;
	}
	.ok-text {
		color: var(--ok, #2a7);
		margin: 0 0 0.7rem;
	}
	dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.3rem 1.2rem;
		margin: 0 0 0.8rem;
		font-size: 0.9rem;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
	}
	.errtext {
		color: var(--bad, #c00);
	}
	.ask {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		flex-wrap: wrap;
		margin-top: 0.8rem;
		font-size: 0.9rem;
	}
	.buttons {
		display: flex;
		gap: 0.5rem;
		margin-top: 0.8rem;
	}
	.badge.warn {
		color: var(--warn, #b80);
		border-color: currentColor;
	}
	.badge.bad {
		color: var(--bad, #c00);
		border-color: currentColor;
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
