<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { formatBytes, formatRelative, zfsParsed } from '#lib/format.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import type { DatasetPageResponse, SnapshotListResponse, SnapshotRow } from '#lib/live.ts';
	import { coverageGaps, describeLifetime, describeSchedule, taskState, taskStateTone, type Gap } from '#lib/snapshots.ts';

	const live = getLive();

	// --- datasets (for coverage and the picker) ---------------------------------------------
	let datasets = $state.raw<Array<{ name: string; snapshotBytes: number | null }> | null>(null);
	let datasetsError = $state<string | null>(null);

	$effect(() => {
		void live.datasetsVersion;
		let cancelled = false;
		fetch('/api/datasets?limit=500')
			.then(async (r) => {
				if (!r.ok) throw await failure(r);
				return (await r.json()) as DatasetPageResponse;
			})
			.then((res) => {
				if (cancelled) return;
				datasets = res.rows
					.map((d) => ({ name: String(d.name), snapshotBytes: numberOrNull(zfsParsed(d.usedbysnapshots)) }))
					.sort((a, b) => a.name.localeCompare(b.name));
				datasetsError = null;
			})
			.catch((err: Error) => {
				if (!cancelled) datasetsError = err.message;
			});
		return () => {
			cancelled = true;
		};
	});

	/** SvelteKit errors arrive as {"message": ...}; show the message, not the JSON. */
	async function failure(r: Response): Promise<Error> {
		const text = await r.text();
		try {
			return new Error((JSON.parse(text) as { message?: string }).message ?? text);
		} catch {
			return new Error(text || r.statusText);
		}
	}

	function numberOrNull(v: unknown): number | null {
		const n = typeof v === 'string' ? Number(v) : v;
		return typeof n === 'number' && Number.isFinite(n) ? n : null;
	}

	const gaps = $derived(datasets ? coverageGaps(datasets.map((d) => d.name), live.snapshotTasks) : null);

	function gapReason(gap: Gap): string {
		switch (gap.coverage.kind) {
			case 'excluded':
				return `excluded from the task on ${gap.coverage.task.dataset}`;
			case 'disabled':
				return `its task on ${gap.coverage.task.dataset} is disabled`;
			default:
				return 'no task';
		}
	}

	// --- selected dataset and its snapshots ---------------------------------------------------
	const selected = $derived(
		page.url.searchParams.get('dataset') ?? (live.snapshotTasks[0]?.dataset ? String(live.snapshotTasks[0].dataset) : null) ?? datasets?.[0]?.name ?? null
	);

	function select(name: string): void {
		const url = new URL(page.url.href);
		url.searchParams.set('dataset', name);
		void goto(url, { replace: true, reset: false });
	}

	let list = $state.raw<SnapshotListResponse | null>(null);
	let loading = $state(false);
	let listError = $state<string | null>(null);
	/** Reload only when a change touches the selected dataset (or a parent, for recursive tasks). */
	let reloadKey = $state(0);
	let lastVersion = live.snapshotsChange.version;

	$effect(() => {
		const change = live.snapshotsChange;
		if (change.version === lastVersion) return;
		lastVersion = change.version;
		const current = selected;
		if (!current) return;
		const touched = change.datasets.length === 0 || change.datasets.some((d) => current === d || current.startsWith(`${d}/`));
		if (touched) reloadKey++;
	});

	$effect(() => {
		const dataset = selected;
		void reloadKey;
		if (!dataset) return;
		let cancelled = false;
		loading = true;
		listError = null;
		fetch(`/api/snapshots?dataset=${encodeURIComponent(dataset)}`)
			.then(async (r) => {
				if (!r.ok) throw await failure(r);
				return (await r.json()) as SnapshotListResponse;
			})
			.then((res) => {
				if (!cancelled) list = res;
			})
			.catch((err: Error) => {
				if (!cancelled) {
					list = null;
					listError = err.message;
				}
			})
			.finally(() => {
				if (!cancelled) loading = false;
			});
		return () => {
			cancelled = true;
		};
	});

	const shown = $derived(list && list.dataset === selected ? list.snapshots : null);
	const selectedBytes = $derived(datasets?.find((d) => d.name === selected)?.snapshotBytes ?? null);
	/** Sum of each snapshot's own "used": what deleting them one by one would free in total. */
	const usedSum = $derived(shown?.reduce((sum, s) => sum + (s.used ?? 0), 0) ?? 0);
	const sharedFloor = $derived(Math.max(usedSum, 1));

	function formatUntil(epochMs: number | null, now = Date.now()): string {
		if (epochMs === null) return '–';
		const s = Math.round((epochMs - now) / 1000);
		if (s <= 0) return 'due now';
		if (s < 3600) return `in ${Math.max(1, Math.round(s / 60))} min`;
		if (s < 86400) return `in ${Math.round(s / 3600)} h`;
		return `in ${Math.round(s / 86400)} d`;
	}

	function expiry(row: SnapshotRow): string {
		if (row.expiresBy === null) return 'kept until deleted';
		return `${formatUntil(row.expires)}${row.expiresBy === 'task' ? '' : ' (set on snapshot)'}`;
	}

	const dateTime = (ms: number | null) => (ms === null ? '' : new Date(ms).toLocaleString());
</script>

<h1>Snapshots</h1>

<section>
	<h2>Periodic snapshot tasks</h2>
	<div class="panel table">
		{#if live.snapshotTasks.length}
			<div class="row head tasks" role="row"><span>Dataset</span><span>Schedule</span><span>Keeps</span><span>Last run</span></div>
			{#each live.snapshotTasks as task (task.id)}
				{@const st = taskState(task.state)}
				<div class="row tasks" role="row">
					<span>
						<button type="button" class="link mono" onclick={() => select(String(task.dataset))}>{task.dataset}</button>
						{#if task.recursive}<span class="muted small">and children{#if task.exclude?.length}, except {task.exclude.join(', ')}{/if}</span>{/if}
						{#if !task.enabled}<span class="badge warn">disabled</span>{/if}
					</span>
					<span>{describeSchedule(task.schedule)}</span>
					<span>{describeLifetime(task.lifetime_value, task.lifetime_unit)}</span>
					<span class="last">
						<span class="badge {taskStateTone(st.state)}">{st.state.toLowerCase()}</span>
						<span title={dateTime(st.at)}>{formatRelative(st.at)}</span>
						{#if st.lastSnapshot}<span class="mono small muted ellipsis" title={st.lastSnapshot}>{st.lastSnapshot.split('@')[1]}</span>{/if}
					</span>
					{#if st.error}<p class="task-error" role="alert">{st.error}</p>{/if}
				</div>
			{/each}
		{:else}
			<div class="empty">No periodic snapshot tasks: TrueNAS takes no snapshots on its own.</div>
		{/if}
	</div>
</section>

<section>
	<h2>Not snapshotted</h2>
	{#if datasetsError}
		<p class="notice error">Could not load datasets: {datasetsError}</p>
	{:else if gaps === null}
		<p class="muted">Loading datasets…</p>
	{:else if gaps.length === 0}
		<p class="muted">Every dataset is covered by a periodic snapshot task.</p>
	{:else}
		<p class="muted small intro">No enabled periodic task snapshots these datasets. Snapshots protect against deleted or changed files, not against losing the pool.</p>
		<div class="panel gaps">
			{#each gaps as gap (gap.dataset)}
				<div class="gap">
					<button type="button" class="link mono" onclick={() => select(gap.dataset)}>{gap.dataset}</button>
					{#if gap.below}<span class="muted small">and {gap.below} below it</span>{/if}
					<span class="badge {gap.coverage.kind === 'none' ? '' : 'warn'}">{gapReason(gap)}</span>
				</div>
			{/each}
		</div>
	{/if}
</section>

<section>
	<div class="browse-top">
		<h2>Browse</h2>
		{#if datasets}
			<select aria-label="Dataset" value={selected ?? ''} onchange={(e) => select(e.currentTarget.value)}>
				{#if selected && !datasets.some((d) => d.name === selected)}<option value={selected}>{selected}</option>{/if}
				{#each datasets as d (d.name)}
					<option value={d.name}>{d.name}{d.snapshotBytes ? ` (${formatBytes(d.snapshotBytes)} in snapshots)` : ''}</option>
				{/each}
			</select>
		{/if}
		{#if shown}
			<span class="muted small">
				{shown.length} snapshot{shown.length === 1 ? '' : 's'}{#if selectedBytes !== null}, {formatBytes(selectedBytes)} held by snapshots{/if}
			</span>
		{/if}
		{#if loading}<span class="muted small">Loading…</span>{/if}
		{#if list?.truncated && list.dataset === selected}<span class="badge warn">showing the first {list.snapshots.length}</span>{/if}
	</div>
	{#if listError}<p class="notice error">{listError}</p>{/if}
	{#if shown && shown.length > 1 && selectedBytes !== null && selectedBytes > 2 * sharedFloor && selectedBytes - usedSum > 1024 ** 3}
		<p class="notice muted">
			These snapshots share most of their {formatBytes(selectedBytes)}: deleting one frees only what its own "Used" shows; deleting all of them frees
			about {formatBytes(selectedBytes)}.
		</p>
	{/if}
	<div class="panel table">
		<div class="row head snaps" role="row"><span>Snapshot</span><span>Created</span><span>Used</span><span>Referenced</span><span>Expires</span></div>
		{#if shown}
			{#each shown as snap (snap.name)}
				<div class="row snaps" role="row">
					<span class="mono ellipsis" title={snap.name}>{snap.snapshotName}</span>
					<span title={dateTime(snap.created)}>{formatRelative(snap.created)}</span>
					<span title="Space only this snapshot holds">{formatBytes(snap.used)}</span>
					<span>{formatBytes(snap.referenced)}</span>
					<span title={dateTime(snap.expires)}>{expiry(snap)}</span>
				</div>
			{:else}
				<div class="empty">No snapshots of {selected} itself.</div>
			{/each}
		{:else if !loading && !listError}
			<div class="empty">Pick a dataset.</div>
		{/if}
	</div>
	<p class="muted small">Shows the snapshots of the dataset itself, not of the datasets below it.</p>
</section>

<style>
	section {
		margin-bottom: 1.6rem;
	}
	h2 {
		font-size: 0.95rem;
		margin: 0 0 0.6rem;
	}
	.table {
		padding: 0;
		overflow-x: auto;
	}
	.row {
		display: grid;
		gap: 0.75rem;
		align-items: center;
		padding: 0.55rem 1rem;
		border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
		min-width: 760px;
	}
	.row:last-child {
		border-bottom: none;
	}
	.row:not(.head):hover {
		background: var(--panel-2);
	}
	.row.tasks {
		grid-template-columns: minmax(200px, 2fr) minmax(130px, 1.1fr) 80px minmax(200px, 1.8fr);
		min-width: 660px;
	}
	.row.snaps {
		grid-template-columns: minmax(220px, 2.2fr) 110px 90px 100px minmax(130px, 1fr);
	}
	.head {
		font-size: 0.75rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--muted);
		border-bottom: 1px solid var(--border);
	}
	.last {
		white-space: nowrap;
		display: flex;
		gap: 0.5rem;
		align-items: baseline;
		min-width: 0;
	}
	.task-error {
		grid-column: 1 / -1;
		margin: 0;
		color: var(--bad);
		font-size: 0.85rem;
		white-space: pre-wrap;
	}
	.ellipsis {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.small {
		font-size: 0.82rem;
	}
	.link {
		all: unset;
		cursor: pointer;
		color: var(--accent);
		margin-right: 0.35rem;
	}
	.link:hover {
		text-decoration: underline;
	}
	.link:focus-visible {
		outline: 2px solid var(--accent);
	}
	.intro {
		margin: -0.2rem 0 0.6rem;
	}
	.gaps {
		padding: 0.3rem 0;
	}
	.gap {
		display: flex;
		gap: 0.5rem;
		align-items: baseline;
		padding: 0.4rem 1rem;
	}
	.browse-top {
		display: flex;
		flex-wrap: wrap;
		gap: 0.8rem;
		align-items: baseline;
		margin-bottom: 0.6rem;
	}
	.browse-top h2 {
		margin: 0;
	}
	select {
		font: inherit;
		max-width: min(420px, 100%);
	}
	.notice {
		font-size: 0.85rem;
	}
	.error {
		color: var(--bad);
	}
</style>
