<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { formatBytes, formatRelative, zfsParsed } from '#lib/format.ts';
	import TaskDelete from '#lib/components/TaskDelete.svelte';
	import TaskEditor from '#lib/components/TaskEditor.svelte';
	import { allParents, buildTree, defaultExpanded, revealed, toggled, visibleRows } from '#lib/dataset-tree.ts';
	import { untrack } from 'svelte';
	import { getLive } from '#lib/live.svelte.ts';
	import type { DatasetDetail } from '#lib/datasets.ts';
	import type { DatasetPageResponse, SnapshotListResponse, SnapshotRow, SnapshotTask } from '#lib/live.ts';
	import { coverageGaps, describeLifetime, describeSchedule, taskState, taskStateTone, type Gap } from '#lib/snapshots.ts';
	import { getViewer } from '#lib/viewer.ts';
	import { postJson } from '#lib/write.ts';

	const live = getLive();
	const viewer = getViewer();
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);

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

	// --- the dataset pane: a tree like a file explorer's folder pane -----------------------------
	const tree = $derived(buildTree(datasets ?? []));
	let expanded = $state.raw<Set<string> | null>(null);
	let treeQuery = $state('');
	const treeRows = $derived(expanded ? visibleRows(tree, expanded, treeQuery) : []);

	$effect(() => {
		// Open the pools the first time, and always the way to the selected dataset (not what the person closed since).
		const t = tree;
		const sel = selected;
		if (!datasets) return;
		untrack(() => {
			const base = expanded ?? defaultExpanded(t);
			expanded = sel && t.nodes.has(sel) ? revealed(t, base, sel) : base;
		});
	});

	function toggleNode(name: string): void {
		if (expanded) expanded = toggled(expanded, name);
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

	// --- changes: snapshot now, select and delete ---------------------------------------------
	let creating = $state(false);
	let newName = $state('');
	let newRecursive = $state(false);
	let busy = $state(false);
	let actionError = $state<string | null>(null);
	let actionNote = $state<string | null>(null);
	/** The periodic-task form: a task to change, or null for a new one; closed when undefined. */
	let taskForm = $state<{ task: SnapshotTask | null } | undefined>();
	/** The task being deleted, when its confirmation is open. */
	let taskDelete = $state<SnapshotTask | undefined>();
	let picked = $state.raw(new Set<string>());
	let confirming = $state(false);
	let openedFromUrl = false;

	const hasChildren = $derived(!!selected && !!datasets?.some((d) => d.name.startsWith(`${selected}/`)));
	const pickedRows = $derived(shown?.filter((s) => picked.has(s.name)) ?? []);
	/** Picked snapshots that have clones: TrueNAS refuses to delete those. */
	const cloned = $derived(pickedRows.filter((s) => s.clones.length > 0));
	/** Picked snapshots that are held: ZFS refuses to destroy those until the hold is released. */
	const heldPicked = $derived(pickedRows.filter((s) => s.holds.length > 0));
	const allPicked = $derived(!!shown && shown.length > 0 && pickedRows.length === shown.length);
	const freesText = $derived.by(() => {
		if (allPicked && selectedBytes !== null) return `about ${formatBytes(selectedBytes)}`;
		return `at least ${formatBytes(pickedRows.reduce((sum, s) => sum + (s.used ?? 0), 0))}`;
	});

	// A different dataset starts clean.
	$effect(() => {
		void selected;
		creating = false;
		confirming = false;
		rollingBack = null;
		picked = new Set();
		actionError = null;
		actionNote = null;
	});

	// /snapshots?dataset=x&new=1 (from Ctrl+K) opens the form once.
	$effect(() => {
		if (!openedFromUrl && canWrite && selected && page.url.searchParams.get('new') === '1') {
			openedFromUrl = true;
			openCreate();
		}
	});

	// Forget picks that are no longer listed (deleted elsewhere, or expired).
	$effect(() => {
		const names = new Set(shown?.map((s) => s.name) ?? []);
		const kept = [...picked].filter((n) => names.has(n));
		if (kept.length !== picked.size) picked = new Set(kept);
	});

	function localStamp(d = new Date()): string {
		const p = (n: number) => String(n).padStart(2, '0');
		return `manual-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}`;
	}

	function openCreate(): void {
		newName = localStamp();
		newRecursive = false;
		actionError = null;
		actionNote = null;
		confirming = false;
		rollingBack = null;
		cloning = null;
		creating = true;
	}

	// --- clone: a new dataset from one snapshot, in the same pool ------------------------------
	let cloning = $state.raw<SnapshotRow | null>(null);
	let cloneParent = $state('');
	let cloneName = $state('');
	const canClone = $derived(canWrite && !!selected);
	const clonePool = $derived(cloning ? cloning.dataset.split('/')[0] : '');
	/** Datasets of the snapshot's pool, for the parent picker. */
	const cloneParents = $derived((datasets ?? []).map((d) => d.name).filter((n) => n.split('/')[0] === clonePool && !n.split('/').some((p) => p.startsWith('.') || p === 'ix-applications' || p === 'ix-apps')));
	const cloneTarget = $derived(cloneParent.trim() && cloneName.trim() ? `${cloneParent.trim()}/${cloneName.trim()}` : null);

	function openClone(snap: SnapshotRow): void {
		creating = false;
		confirming = false;
		rollingBack = null;
		actionError = null;
		actionNote = null;
		const parts = snap.dataset.split('/');
		cloneParent = parts.length > 1 ? parts.slice(0, -1).join('/') : snap.dataset;
		const base = parts[parts.length - 1]!;
		cloneName = `${base}-clone-${snap.snapshotName}`.replace(/[^A-Za-z0-9_.:-]+/g, '-').slice(0, 128);
		cloning = snap;
	}

	async function clone(): Promise<void> {
		if (!cloning) return;
		busy = true;
		actionError = null;
		const snap = cloning;
		const r = await postJson<{ dataset: string }>('/api/snapshots/clone', { name: snap.name, parent: cloneParent.trim(), newName: cloneName.trim() });
		busy = false;
		if (!r.ok) {
			actionError = r.message;
			return;
		}
		cloning = null;
		actionNote = `Cloned ${snap.name} to ${r.data.dataset}.`;
		reloadKey++;
	}

	// --- hold, release and rename ---------------------------------------------------------------
	let renaming = $state.raw<SnapshotRow | null>(null);
	let renameTo = $state('');

	/** Held by TrueNAS's own tag only: the one hold Remora places and releases. */
	const ownHold = (s: SnapshotRow) => s.holds.length === 1 && s.holds[0] === 'truenas';
	/** A snapshot held by something else (a replication) or made by a periodic task is not renamed here. */
	function renameProblem(s: SnapshotRow): string | null {
		if (s.taskId !== null) return 'A periodic snapshot task made it: renamed, it would stop expiring with the task';
		const others = s.holds.filter((t) => t !== 'truenas');
		if (others.length) return `Held by ${others.join(', ')}: something follows it by name`;
		return null;
	}

	async function keep(action: 'snapshot-hold' | 'snapshot-release', snap: SnapshotRow): Promise<void> {
		busy = true;
		actionError = null;
		actionNote = null;
		const r = await postJson('/api/snapshots/modify', { action, name: snap.name });
		busy = false;
		reloadKey++;
		if (!r.ok) {
			actionError = r.message;
			return;
		}
		actionNote = action === 'snapshot-hold' ? `Holding ${snap.snapshotName}: it can't be deleted until the hold is released.` : `Released the hold on ${snap.snapshotName}.`;
	}

	function openRename(snap: SnapshotRow): void {
		creating = false;
		cloning = null;
		confirming = false;
		rollingBack = null;
		actionError = null;
		actionNote = null;
		renameTo = snap.snapshotName;
		renaming = snap;
	}

	async function rename(): Promise<void> {
		if (!renaming) return;
		busy = true;
		actionError = null;
		const snap = renaming;
		const r = await postJson('/api/snapshots/modify', { action: 'snapshot-rename', name: snap.name, newName: renameTo.trim() });
		busy = false;
		reloadKey++;
		if (!r.ok) {
			actionError = r.message;
			return;
		}
		renaming = null;
		actionNote = `Renamed ${snap.snapshotName} to ${renameTo.trim()}.`;
	}

	// --- rollback: only to the newest snapshot, with the dataset name typed again --------------
	let rollingBack = $state.raw<SnapshotRow | null>(null);
	let rollbackTyped = $state('');
	let rollbackDetail = $state.raw<DatasetDetail | null>(null);
	let rollbackDetailError = $state<string | null>(null);
	/** Offered for a pool's datasets, not for the pool's own root dataset. */
	const canRollback = $derived(canWrite && !!selected && selected.includes('/'));

	async function openRollback(snap: SnapshotRow): Promise<void> {
		creating = false;
		cloning = null;
		confirming = false;
		actionError = null;
		actionNote = null;
		rollbackTyped = '';
		rollbackDetail = null;
		rollbackDetailError = null;
		rollingBack = snap;
		try {
			const r = await fetch(`/api/datasets/item?name=${encodeURIComponent(snap.dataset)}`);
			if (!r.ok) throw await failure(r);
			const detail = (await r.json()) as DatasetDetail;
			if (rollingBack?.name === snap.name) rollbackDetail = detail;
		} catch (err) {
			if (rollingBack?.name === snap.name) rollbackDetailError = (err as Error).message;
		}
	}

	async function rollBack(): Promise<void> {
		if (!rollingBack) return;
		busy = true;
		actionError = null;
		const snap = rollingBack;
		const r = await postJson<{ rolledBack: string }>('/api/snapshots/rollback', { name: snap.name, confirm: rollbackTyped });
		busy = false;
		reloadKey++;
		if (!r.ok) {
			actionError = r.message;
			return;
		}
		rollingBack = null;
		actionNote = `Rolled ${snap.dataset} back to ${snap.snapshotName}.`;
	}

	async function create(): Promise<void> {
		if (!selected) return;
		busy = true;
		actionError = null;
		const r = await postJson<{ snapshot: string }>('/api/snapshots', { dataset: selected, name: newName.trim(), recursive: newRecursive });
		busy = false;
		if (!r.ok) {
			actionError = r.message;
			return;
		}
		creating = false;
		actionNote = `Created ${r.data.snapshot}${newRecursive ? ' and the same snapshot of the datasets below it' : ''}.`;
		reloadKey++;
	}

	function toggle(name: string): void {
		const next = new Set(picked);
		if (next.has(name)) next.delete(name);
		else next.add(name);
		picked = next;
	}

	function toggleAll(): void {
		picked = allPicked ? new Set() : new Set(shown?.map((s) => s.name) ?? []);
	}

	async function remove(): Promise<void> {
		busy = true;
		actionError = null;
		const names = pickedRows.map((s) => s.name);
		const r = await postJson<{ deleted: string[] }>('/api/snapshots/delete', { names });
		busy = false;
		confirming = false;
		picked = new Set();
		reloadKey++;
		if (!r.ok) {
			actionError = r.message;
			return;
		}
		const n = r.data.deleted.length;
		actionNote = `Deleted ${n} snapshot${n === 1 ? '' : 's'}.`;
	}
</script>

<h1>Snapshots</h1>

<section>
	<div class="browse-top">
		<h2>Periodic snapshot tasks</h2>
		{#if canWrite}<button type="button" class="new" onclick={() => { actionNote = null; taskDelete = undefined; taskForm = { task: null }; }}>New task…</button>{/if}
	</div>
	{#if actionNote && !taskForm && !taskDelete}<p class="notice ok-text" role="status">{actionNote}</p>{/if}
	{#if taskForm}
		{#key taskForm}
			<TaskEditor
				task={taskForm.task}
				datasets={(datasets ?? []).map((d) => d.name)}
				onclose={() => (taskForm = undefined)}
				ondone={(message) => {
					taskForm = undefined;
					actionNote = message;
				}}
			/>
		{/key}
	{/if}
	{#if taskDelete}
		{#key taskDelete.id}
			<TaskDelete
				task={taskDelete}
				onclose={() => (taskDelete = undefined)}
				ondone={(message) => {
					taskDelete = undefined;
					actionNote = message;
				}}
			/>
		{/key}
	{/if}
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
						{#if canWrite}<button type="button" class="link-btn" onclick={() => { actionNote = null; taskDelete = undefined; taskForm = { task }; }} aria-label="Change the task for {task.dataset}">Edit</button>
							<button type="button" class="link-btn" onclick={() => { actionNote = null; taskForm = undefined; taskDelete = task; }} aria-label="Delete the task for {task.dataset}">Delete…</button>{/if}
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
	<h2>Browse</h2>
	<div class="explorer">
	<nav class="pane" aria-label="Datasets">
		<div class="pane-top">
			<input type="search" bind:value={treeQuery} placeholder="Find a dataset…" aria-label="Find a dataset" autocomplete="off" spellcheck="false" />
			<button type="button" class="mini" onclick={() => (expanded = allParents(tree))} disabled={!datasets || !!treeQuery.trim()} title="Open every dataset">Expand</button>
			<button type="button" class="mini" onclick={() => (expanded = new Set())} disabled={!datasets || !!treeQuery.trim()} title="Close every dataset">Collapse</button>
		</div>
		<div class="tree" role="tree">
			{#if datasetsError}
				<p class="notice error">Could not load the datasets: {datasetsError}</p>
			{:else if !datasets}
				<p class="muted small pad">Loading…</p>
			{:else}
				{#each treeRows as r (r.node.name)}
					{@const node = r.node}
					<div
						class="node"
						class:current={node.name === selected}
						class:dim={!!treeQuery.trim() && !r.match}
						role="treeitem"
						aria-selected={node.name === selected}
						aria-level={node.depth + 1}
						aria-expanded={node.children.length ? r.open : undefined}
						style:padding-left="{0.3 + node.depth * 0.9}rem"
					>
						{#if node.children.length}
							<button type="button" class="chev" class:open={r.open} onclick={() => toggleNode(node.name)} disabled={!!treeQuery.trim()} aria-label="{r.open ? 'Close' : 'Open'} {node.name}" title={r.open ? 'Close' : 'Open'}>
								<svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><path d="M3 1.5 7 5 3 8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
							</button>
						{:else}
							<span class="chev-space"></span>
						{/if}
						<button type="button" class="pick" onclick={() => select(node.name)} title={node.name}>
							<span class="ellipsis">{node.label}</span>
							{#if node.data.snapshotBytes}<span class="muted small snapsize" title="Held by snapshots">{formatBytes(node.data.snapshotBytes)}</span>{/if}
						</button>
					</div>
				{:else}
					<p class="muted small pad">{treeQuery.trim() ? 'No dataset matches.' : 'No datasets.'}</p>
				{/each}
			{/if}
		</div>
	</nav>
	<div class="content">
	<div class="browse-top">
		{#if selected}<strong class="mono ellipsis" title={selected}>{selected}</strong>{/if}
		{#if shown}
			<span class="muted small">
				{shown.length} snapshot{shown.length === 1 ? '' : 's'}{#if selectedBytes !== null}, {formatBytes(selectedBytes)} held by snapshots{/if}
			</span>
		{/if}
		{#if loading}<span class="muted small">Loading…</span>{/if}
		{#if list?.truncated && list.dataset === selected}<span class="badge warn">showing the first {list.snapshots.length}</span>{/if}
		{#if canWrite && selected}
			<button type="button" class="primary push" onclick={openCreate} disabled={creating}>Snapshot now</button>
		{/if}
	</div>
	{#if viewer?.isAdmin && !live.connection.writes.enabled}
		<p class="notice muted">Changes are off: {live.connection.writes.reason}</p>
	{/if}
	{#if listError}<p class="notice error">{listError}</p>{/if}
	{#if actionNote}<p class="notice ok-text" role="status">{actionNote}</p>{/if}
	{#if actionError}<p class="notice error" role="alert">{actionError}</p>{/if}
	{#if creating && selected}
		<form
			class="panel form"
			onsubmit={(e) => {
				e.preventDefault();
				void create();
			}}
		>
			<label class="name">
				<span class="muted small">Name</span>
				<span class="field"><span class="mono muted">{selected}@</span><input bind:value={newName} required maxlength="200" pattern={'[A-Za-z0-9][A-Za-z0-9_.:\\-]*'} aria-label="Snapshot name" /></span>
			</label>
			{#if hasChildren}
				<label class="check"><input type="checkbox" bind:checked={newRecursive} /> Also snapshot every dataset below it, under the same name</label>
			{/if}
			<p class="muted small">Kept until someone deletes it: no periodic task removes snapshots it didn't take.</p>
			<div class="buttons">
				<button type="button" onclick={() => (creating = false)} disabled={busy}>Cancel</button>
				<button type="submit" class="primary" disabled={busy}>{busy ? 'Creating…' : 'Create snapshot'}</button>
			</div>
		</form>
	{/if}
	{#if rollingBack}
		<div class="panel confirm" role="alert">
			<p>
				<strong>Roll back {rollingBack.dataset} to {rollingBack.snapshotName}?</strong>
				Everything written to it since {dateTime(rollingBack.created)} is destroyed and can't be recovered: new and changed files are gone, deleted ones come back.
			</p>
			<ul>
				<li>The snapshot itself and the older ones stay. It is the newest, so none is destroyed.</li>
				{#if rollbackDetail?.children}<li>The {rollbackDetail.children} dataset{rollbackDetail.children === 1 ? '' : 's'} below it are not touched.</li>{/if}
				{#if rollbackDetail?.attachments.length}
					<li>
						<strong>In use:</strong>
						{rollbackDetail.attachments.map((a) => `${a.type.toLowerCase()} ${a.names.slice(0, 3).join(', ')}${a.names.length > 3 ? ` and ${a.names.length - 3} more` : ''}`).join('; ')}.
						Clients with files open may get errors; stop an app that uses it first.
					</li>
				{:else if !rollbackDetail && !rollbackDetailError}
					<li class="muted">Checking what uses it…</li>
				{/if}
				{#if rollbackDetailError}<li class="muted">Could not check what uses it: {rollbackDetailError}</li>{/if}
			</ul>
			<label class="name">
				<span class="muted small">Type <span class="mono">{rollingBack.dataset}</span> to confirm</span>
				<input class="mono" bind:value={rollbackTyped} autocomplete="off" spellcheck="false" aria-label="Dataset name" />
			</label>
			<div class="buttons">
				<button type="button" onclick={() => (rollingBack = null)} disabled={busy}>Keep it as it is</button>
				<button type="button" class="danger" onclick={rollBack} disabled={busy || rollbackTyped !== rollingBack.dataset}>{busy ? 'Rolling back…' : 'Roll back'}</button>
			</div>
		</div>
	{/if}
	{#if cloning}
		<form class="panel form" onsubmit={(e) => { e.preventDefault(); void clone(); }}>
			<p>
				<strong>Clone {cloning.name}?</strong>
				This makes a new dataset that starts as a copy of {cloning.dataset} at {dateTime(cloning.created)}. Nothing in {cloning.dataset} changes.
			</p>
			<label class="name">
				<span class="muted small">Put it under</span>
				<input class="mono" bind:value={cloneParent} list="clone-parents" autocomplete="off" spellcheck="false" aria-label="Parent dataset" />
				<datalist id="clone-parents">{#each cloneParents as n (n)}<option value={n}></option>{/each}</datalist>
			</label>
			<label class="name">
				<span class="muted small">Name of the new dataset</span>
				<input class="mono" bind:value={cloneName} autocomplete="off" spellcheck="false" aria-label="New dataset name" />
			</label>
			{#if cloneTarget}<p class="muted small">Creates <span class="mono">{cloneTarget}</span>, in pool {clonePool}.</p>{/if}
			<ul>
				<li>It takes no space at first; it grows as it differs from the snapshot.</li>
				<li>The snapshot can't be deleted while the clone exists. Delete the clone first (dataset editor) to free it again.</li>
				<li>It is not shared, and not on the Files page: that is the dataset editor's job afterwards.</li>
			</ul>
			<div class="buttons">
				<button type="button" onclick={() => (cloning = null)} disabled={busy}>Cancel</button>
				<button type="submit" class="primary" disabled={busy || !cloneTarget}>{busy ? 'Cloning…' : 'Clone'}</button>
			</div>
		</form>
	{/if}
	{#if renaming}
		<form class="panel form" onsubmit={(e) => { e.preventDefault(); void rename(); }}>
			<p><strong>Rename {renaming.name}?</strong></p>
			<label class="name">
				<span class="muted small">New name</span>
				<span class="field"><span class="mono muted">{renaming.dataset}@</span><input bind:value={renameTo} required maxlength="200" pattern={'[A-Za-z0-9][A-Za-z0-9_.:\\-]*'} autocomplete="off" spellcheck="false" aria-label="New snapshot name" /></span>
			</label>
			<ul>
				<li>Nothing else about the snapshot changes: its contents, size and date stay.</li>
				<li>A replication that uses this snapshot as the starting point for its next run would lose it. Remora can't see replications, so check that first.</li>
				<li>A periodic snapshot task finds its own snapshots by name: a name that matches its pattern can be taken over by it and removed when it expires.</li>
			</ul>
			<div class="buttons">
				<button type="button" onclick={() => (renaming = null)} disabled={busy}>Cancel</button>
				<button type="submit" class="primary" disabled={busy || !renameTo.trim() || renameTo.trim() === renaming.snapshotName}>{busy ? 'Renaming…' : 'Rename'}</button>
			</div>
		</form>
	{/if}
	{#if canWrite && pickedRows.length && !confirming}
		<div class="selbar">
			<span>{pickedRows.length} selected</span>
			<button type="button" class="danger" onclick={() => (confirming = true)}>Delete…</button>
			<button type="button" onclick={() => (picked = new Set())}>Clear</button>
		</div>
	{/if}
	{#if confirming && pickedRows.length}
		<div class="panel confirm" role="alert">
			<p>
				<strong>Delete {pickedRows.length} snapshot{pickedRows.length === 1 ? '' : 's'} of {selected}?</strong>
				This can't be undone. The dataset's current files are not touched.
			</p>
			<ul>
				{#each pickedRows.slice(0, 5) as s (s.name)}<li class="mono">{s.snapshotName}</li>{/each}
				{#if pickedRows.length > 5}<li class="muted">and {pickedRows.length - 5} more</li>{/if}
			</ul>
			<p class="muted small">
				Frees {freesText}{#if !allPicked}: what each holds alone. Space they share only with each other is freed too; space shared with snapshots you keep is not{/if}.
			</p>
			{#if pickedRows.some((s) => s.expiresBy === 'task')}<p class="muted small">Some of them would be removed by their periodic task anyway.</p>{/if}
			{#if cloned.length}
				<p class="error" role="alert">
					{cloned.map((s) => s.snapshotName).join(', ')} {cloned.length === 1 ? 'has' : 'have'} clones ({cloned.flatMap((s) => s.clones).join(', ')}). TrueNAS won't delete a snapshot
					while a clone of it exists: delete the clone first (dataset editor), or leave {cloned.length === 1 ? 'it' : 'those'} out.
				</p>
			{/if}
			{#if heldPicked.length}
				<p class="error" role="alert">{heldPicked.map((s) => s.snapshotName).join(', ')} {heldPicked.length === 1 ? 'is' : 'are'} held. Release the hold first (the Release button on its row), or leave {heldPicked.length === 1 ? 'it' : 'those'} out.</p>
			{/if}
			<div class="buttons">
				<button type="button" onclick={() => (confirming = false)} disabled={busy}>Keep them</button>
				<button type="button" class="danger" onclick={remove} disabled={busy || cloned.length > 0 || heldPicked.length > 0}>{busy ? 'Deleting…' : `Delete ${pickedRows.length}`}</button>
			</div>
		</div>
	{/if}
	{#if shown && shown.length > 1 && selectedBytes !== null && selectedBytes > 2 * sharedFloor && selectedBytes - usedSum > 1024 ** 3}
		<p class="notice muted">
			These snapshots share most of their {formatBytes(selectedBytes)}: deleting one frees only what its own "Used" shows; deleting all of them frees
			about {formatBytes(selectedBytes)}.
		</p>
	{/if}
	<div class="panel table">
		<div class="row head snaps" class:selectable={canWrite} role="row">
			{#if canWrite}<span><input type="checkbox" checked={allPicked} disabled={!shown?.length} onchange={toggleAll} aria-label="Select all" /></span>{/if}
			<span>Snapshot</span><span>Created</span><span>Used</span><span>Referenced</span><span>Expires</span>
		</div>
		{#if shown}
			{#each shown as snap, i (snap.name)}
				<div class="row snaps" class:selectable={canWrite} class:picked={picked.has(snap.name)} role="row">
					{#if canWrite}<span><input type="checkbox" checked={picked.has(snap.name)} onchange={() => toggle(snap.name)} aria-label="Select {snap.snapshotName}" /></span>{/if}
					<span class="snapname">
						<span class="mono ellipsis" title={snap.name}>{snap.snapshotName}</span>
						{#if canClone}
							<button type="button" class="link-btn" onclick={() => openClone(snap)} disabled={busy} title="New dataset from this snapshot">Clone…</button>
						{/if}
						{#if canWrite && i === 0 && canRollback}
							<button
								type="button"
								class="link-btn"
								onclick={() => openRollback(snap)}
								disabled={busy || snap.clones.length > 0}
								title={snap.clones.length ? 'Cloned: delete the clone first, TrueNAS will not roll back past a clone' : `Return ${snap.dataset} to this snapshot`}>Roll back…</button
							>
						{/if}
						{#if canWrite && !snap.holds.includes('truenas')}
							<button type="button" class="link-btn" onclick={() => keep('snapshot-hold', snap)} disabled={busy} title="Stop it from being deleted until the hold is released">Hold</button>
						{:else if canWrite && ownHold(snap)}
							<button type="button" class="link-btn" onclick={() => keep('snapshot-release', snap)} disabled={busy} title="Let it be deleted again">Release</button>
						{/if}
						{#if canWrite}
							<button type="button" class="link-btn" onclick={() => openRename(snap)} disabled={busy || !!renameProblem(snap)} title={renameProblem(snap) ?? 'Change its name'}>Rename…</button>
						{/if}
						{#if snap.holds.length}
							<span class="badge warn" title={`Held by ${snap.holds.join(', ')}: it can't be deleted until released`}>held{snap.holds.length === 1 && snap.holds[0] === 'truenas' ? '' : ` by ${snap.holds.filter((t) => t !== 'truenas').join(', ')}`}</span>
						{/if}
						{#if snap.clones.length}
							<span class="badge" title={snap.clones.join(', ')}>{snap.clones.length === 1 ? '1 clone' : `${snap.clones.length} clones`}</span>
						{/if}
					</span>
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
	</div>
	</div>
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
		grid-template-columns: minmax(200px, 2.2fr) 90px 70px 90px minmax(90px, 1fr);
		min-width: 640px;
	}
	.row.snaps.selectable {
		grid-template-columns: 24px minmax(200px, 2.2fr) 90px 70px 90px minmax(90px, 1fr);
	}
	.snapname {
		display: flex;
		flex-wrap: wrap;
		row-gap: 0.2rem;
		gap: 0.6rem;
		align-items: baseline;
		min-width: 0;
	}
	.badge {
		flex: none;
		padding: 0.05rem 0.45rem;
		font-size: 0.75rem;
		border-radius: 999px;
		border: 1px solid var(--border);
		color: var(--muted, inherit);
		white-space: nowrap;
	}
	.link-btn {
		flex: none;
		padding: 0.15rem 0.5rem;
		font-size: 0.82rem;
		color: var(--bad);
	}
	.row.picked {
		background: color-mix(in srgb, var(--accent) 8%, transparent);
	}
	button {
		font: inherit;
		padding: 0.3rem 0.8rem;
		border-radius: 6px;
		border: 1px solid var(--border);
		background: var(--panel);
		color: inherit;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
	button.primary {
		background: var(--accent);
		border-color: var(--accent);
		color: #fff;
	}
	button.danger {
		background: var(--bad);
		border-color: var(--bad);
		color: #fff;
	}
	.push {
		margin-left: auto;
	}
	.form,
	.confirm {
		padding: 0.9rem 1rem;
		margin-bottom: 0.8rem;
		display: grid;
		gap: 0.6rem;
	}
	.confirm {
		border-color: var(--bad);
	}
	.confirm p,
	.form p {
		margin: 0;
	}
	.confirm ul {
		margin: 0;
		padding-left: 1.2rem;
	}
	.name {
		display: grid;
		gap: 0.25rem;
	}
	.field {
		display: flex;
		align-items: center;
		gap: 0.2rem;
	}
	.field input {
		font: inherit;
		font-family: var(--mono);
		flex: 1;
		min-width: 0;
	}
	.check {
		display: flex;
		gap: 0.4rem;
		align-items: center;
	}
	.buttons {
		display: flex;
		gap: 0.5rem;
		justify-content: flex-end;
	}
	.selbar {
		display: flex;
		gap: 0.6rem;
		align-items: center;
		margin-bottom: 0.6rem;
	}
	.ok-text {
		color: var(--ok);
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
		flex-wrap: wrap;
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
	.explorer {
		display: grid;
		grid-template-columns: minmax(220px, 300px) minmax(0, 1fr);
		gap: 1rem;
		align-items: start;
	}
	.content {
		min-width: 0;
	}
	.pane {
		position: sticky;
		top: 0.5rem;
		display: flex;
		flex-direction: column;
		border: 1px solid var(--border);
		border-radius: 8px;
		background: var(--panel);
		max-height: calc(100vh - 2rem);
		min-height: 14rem;
	}
	.pane-top {
		display: flex;
		gap: 0.3rem;
		padding: 0.5rem;
		border-bottom: 1px solid var(--border);
	}
	.pane-top input {
		flex: 1;
		min-width: 0;
		font: inherit;
	}
	.mini {
		padding: 0.15rem 0.45rem;
		font-size: 0.78rem;
	}
	.tree {
		overflow: auto;
		padding: 0.3rem 0;
		flex: 1;
	}
	.node {
		display: flex;
		align-items: center;
		min-width: 0;
		padding-right: 0.4rem;
	}
	.node:hover {
		background: var(--panel-2);
	}
	.node.current {
		background: color-mix(in srgb, var(--accent) 14%, transparent);
	}
	.node.dim .pick {
		opacity: 0.55;
	}
	.chev,
	.chev-space {
		flex: none;
		width: 22px;
		height: 22px;
	}
	.chev {
		all: unset;
		box-sizing: border-box;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
		color: var(--muted);
		border-radius: 4px;
	}
	.chev:hover:not(:disabled) {
		color: inherit;
		background: var(--panel-2);
	}
	.chev:disabled {
		cursor: default;
		opacity: 0.4;
	}
	.chev:focus-visible {
		outline: 2px solid var(--accent);
	}
	.chev svg {
		transition: transform 0.12s;
	}
	.chev.open svg {
		transform: rotate(90deg);
	}
	.pick {
		all: unset;
		flex: 1;
		min-width: 0;
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 0.5rem;
		padding: 0.3rem 0.2rem;
		cursor: pointer;
		font-size: 0.9rem;
	}
	.pick:focus-visible {
		outline: 2px solid var(--accent);
	}
	.snapsize {
		flex: none;
	}
	.pad {
		padding: 0.5rem 0.8rem;
	}
	@media (max-width: 760px) {
		.explorer {
			grid-template-columns: minmax(0, 1fr);
		}
		.pane {
			position: static;
			max-height: 16rem;
			min-height: 0;
		}
	}
	.notice {
		font-size: 0.85rem;
	}
	.error {
		color: var(--bad);
	}
</style>
