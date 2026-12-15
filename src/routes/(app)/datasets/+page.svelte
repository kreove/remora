<script lang="ts">
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount, untrack } from 'svelte';
	import DatasetEditor from '#lib/components/DatasetEditor.svelte';
	import DatasetMoveDialog from '#lib/components/DatasetMoveDialog.svelte';
	import DatasetQuotaDialog from '#lib/components/DatasetQuotaDialog.svelte';
	import ZvolDialog from '#lib/components/ZvolDialog.svelte';
	import { allParents, buildTree, defaultExpanded, matches, revealed, toggled, visibleRows } from '#lib/dataset-tree.ts';
	import { formatBytes, zfsParsed, zfsValue } from '#lib/format.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import type { Dataset, DatasetPageResponse } from '#lib/live.ts';
	import { getViewer } from '#lib/viewer.ts';

	const live = getLive();
	const viewer = getViewer();
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);
	/** The editor: a dataset to change (name), or a new one below `parent` (name null). */
	let editing = $state<{ name: string | null; parent?: string } | null>(null);
	/** The volume dialog: a volume to look at (name), or a new one inside `parent` (name null). */
	let zvol = $state<{ name: string | null; parent?: string } | null>(null);
	/** The rename, move or promote dialog for one dataset. */
	let quotas = $state<string | null>(null);
	let moving = $state<{ name: string; mode: 'rename' | 'promote' } | null>(null);

	const ROW_HEIGHT = 34;
	const PAGE_SIZE = 500;
	const OVERSCAN = 12;
	const STORE_KEY = 'remora.datasets.open';
	const INDENT = 18;

	let search = $state(page.url.searchParams.get('q') ?? '');
	let query = $state(untrack(() => search));
	/** Every dataset, loaded once (a page at a time); the tree, the search and what is open all work on this. */
	let all = $state.raw<Dataset[] | null>(null);
	let error = $state<string | null>(null);
	let scrollTop = $state(0);
	let viewport = $state(600);
	let scroller: HTMLDivElement | undefined = $state();
	/** Names of the open datasets; null until the list is loaded (then the saved choice, or the pools). */
	let expanded = $state.raw<Set<string> | null>(null);

	let generation = 0;
	let known = new Set<string>();

	const tree = $derived(buildTree((all ?? []).map((d) => ({ ...d, name: String(d.name) }))));
	const rows = $derived(all && expanded ? visibleRows(tree, expanded, query) : []);
	const total = $derived(all ? all.length : null);
	const searching = $derived(query.trim().length > 0);

	const first = $derived(Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN));
	const last = $derived(Math.min(rows.length - 1, Math.ceil((scrollTop + viewport) / ROW_HEIGHT) + OVERSCAN));
	const visible = $derived(last >= first ? Array.from({ length: last - first + 1 }, (_, i) => first + i) : []);

	function saved(): Set<string> | null {
		try {
			const raw = localStorage.getItem(STORE_KEY);
			const list = raw ? (JSON.parse(raw) as unknown) : null;
			return Array.isArray(list) ? new Set(list.filter((x): x is string => typeof x === 'string')) : null;
		} catch {
			return null;
		}
	}

	async function fetchPage(index: number): Promise<DatasetPageResponse> {
		const params = new URLSearchParams({ offset: String(index * PAGE_SIZE), limit: String(PAGE_SIZE) });
		const res = await fetch(`/api/datasets?${params}`);
		if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? `HTTP ${res.status}`);
		return (await res.json()) as DatasetPageResponse;
	}

	/** Reads every dataset. The old list stays on screen until the new one is complete. */
	async function load(): Promise<void> {
		const gen = ++generation;
		try {
			const head = await fetchPage(0);
			const rest = Math.max(0, Math.ceil(head.total / PAGE_SIZE) - 1);
			const more = await Promise.all(Array.from({ length: rest }, (_, i) => fetchPage(i + 1)));
			if (gen !== generation) return;
			const rowsNow = [head, ...more].flatMap((p) => p.rows);
			const names = rowsNow.map((d) => String(d.name));
			const firstLoad = all === null;
			const next = buildTree(rowsNow.map((d) => ({ ...d, name: String(d.name) })));
			if (firstLoad) {
				expanded = saved() ?? defaultExpanded(next);
			} else {
				// A dataset that was not there before (just created, say) is shown: open what is above it.
				let open = expanded ?? new Set<string>();
				for (const name of names) if (!known.has(name)) open = revealed(next, open, name);
				expanded = open;
			}
			known = new Set(names);
			all = rowsNow;
			error = null;
		} catch (err) {
			if (gen === generation) error = (err as Error).message;
		}
	}

	onMount(() => void load());

	// A dataset change pushed by TrueNAS: read the list again.
	let seenVersion = untrack(() => live.datasetsVersion);
	$effect(() => {
		const v = live.datasetsVersion;
		if (v === seenVersion) return;
		seenVersion = v;
		untrack(() => void load());
	});

	// Remember what is open.
	$effect(() => {
		if (!expanded) return;
		const list = [...expanded];
		try {
			localStorage.setItem(STORE_KEY, JSON.stringify(list));
		} catch {
			// private mode or full: the choice just isn't remembered
		}
	});

	// Debounce typing; keep the query in the URL so it can be shared and reloaded.
	$effect(() => {
		const value = search.trim();
		const timer = setTimeout(() => {
			if (value === query) return;
			query = value;
			scroller?.scrollTo({ top: 0 });
			const url = new URL(page.url.href);
			if (value) url.searchParams.set('q', value);
			else url.searchParams.delete('q');
			replaceState(url, page.state);
		}, 200);
		return () => clearTimeout(timer);
	});

	// Navigation to /datasets?q=… from the command palette while already on this page.
	$effect(() => {
		const q = page.url.searchParams.get('q') ?? '';
		untrack(() => {
			if (q !== query) {
				search = q;
				query = q;
			}
		});
	});

	function toggle(name: string): void {
		if (expanded) expanded = toggled(expanded, name);
	}

	function expandAll(): void {
		expanded = allParents(tree);
	}

	function collapseAll(): void {
		expanded = new Set();
		scroller?.scrollTo({ top: 0 });
	}

	/** The label split around the search text, to highlight it. */
	function pieces(label: string, q: string): Array<{ text: string; hit: boolean }> {
		const needle = q.trim().toLowerCase();
		const at = needle ? label.toLowerCase().indexOf(needle) : -1;
		if (at < 0) return [{ text: label, hit: false }];
		return [
			{ text: label.slice(0, at), hit: false },
			{ text: label.slice(at, at + needle.length), hit: true },
			{ text: label.slice(at + needle.length), hit: false }
		].filter((p) => p.text);
	}

	function ratio(prop: unknown): string {
		const v = zfsValue(prop);
		return v === '–' || v.endsWith('x') ? v : `${v}x`;
	}

	const matchCount = $derived(searching ? rows.filter((r) => r.match).length : 0);
</script>

<div class="top">
	<h1>Datasets</h1>
	<input type="search" bind:value={search} placeholder="Filter by name…" aria-label="Filter datasets by name" />
	<div class="group" role="group" aria-label="Open or close the tree">
		<button type="button" onclick={expandAll} disabled={!all || searching} title="Open every dataset that has others below it">Expand all</button>
		<button type="button" onclick={collapseAll} disabled={!all || searching} title="Close everything: only the pools stay">Collapse all</button>
	</div>
	{#if canWrite}<button type="button" class="new" onclick={() => (editing = { name: null, parent: searching && matchCount === 1 ? (rows.find((r) => r.match)?.node.name ?? '') : '' })}>New dataset</button>{/if}
	{#if canWrite}<button type="button" class="new" onclick={() => (zvol = { name: null, parent: searching && matchCount === 1 && rows.find((r) => r.match)?.node.data?.type === 'FILESYSTEM' ? (rows.find((r) => r.match)?.node.name ?? '') : '' })} title="A disk for iSCSI, NVMe-oF or a virtual machine">New volume</button>{/if}
	<span class="muted num">
		{#if total === null}{error ? '' : 'Loading…'}{:else if searching}{matchCount.toLocaleString()} of {total.toLocaleString()} datasets match{:else}{total.toLocaleString()} datasets{/if}
	</span>
</div>

{#if error}<div class="panel error">Could not load datasets: {error}</div>{/if}

<div class="table panel" role="treegrid" aria-rowcount={rows.length}>
	<div class="row head" role="row">
		<span role="columnheader">Name</span>
		<span role="columnheader">Type</span>
		<span role="columnheader" class="r">Used</span>
		<span role="columnheader" class="r">Available</span>
		<span role="columnheader" class="r">Snapshots</span>
		<span role="columnheader" class="r">Ratio</span>
		<span role="columnheader">Encryption</span>
		<span role="columnheader">Mountpoint</span>
		<span role="columnheader"></span>
	</div>
	<div class="scroller" bind:this={scroller} bind:clientHeight={viewport} onscroll={(e) => (scrollTop = e.currentTarget.scrollTop)}>
		<div class="spacer" style:height="{rows.length * ROW_HEIGHT}px" role="rowgroup">
			{#each visible as i (rows[i]?.node.name ?? i)}
				{@const r = rows[i]}
				{#if r}
					{@const node = r.node}
					{@const ds = node.data}
					{@const name = node.name}
					<div
						class="row"
						class:dim={searching && !r.match}
						role="row"
						aria-level={node.depth + 1}
						aria-expanded={node.children.length ? r.open : undefined}
						aria-rowindex={i + 1}
						style:transform="translateY({i * ROW_HEIGHT}px)"
					>
						<span class="name" title={name}>
							{#each Array.from({ length: node.depth }, (_, k) => k) as k (k)}<span class="guide" style:width="{INDENT}px"></span>{/each}
							{#if node.children.length}
								<button type="button" class="chev" class:open={r.open} onclick={() => toggle(name)} disabled={searching} aria-label="{r.open ? 'Close' : 'Open'} {name}" title={r.open ? 'Close' : 'Open'}>
									<svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><path d="M3 1.5 7 5 3 8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
								</button>
							{:else}
								<span class="chev-space" style:width="22px"></span>
							{/if}
							<span class="label" class:root={node.depth === 0}>
								{#each pieces(node.label, query) as p, pi (pi)}{#if p.hit}<mark>{p.text}</mark>{:else}{p.text}{/if}{/each}
							</span>
							{#if node.descendants > 0 && !r.open}<span class="below" title="{node.descendants} dataset{node.descendants === 1 ? '' : 's'} below">{node.descendants}</span>{/if}
						</span>
						<span class="muted">{ds.type === 'VOLUME' ? 'zvol' : 'fs'}</span>
						<span class="r num">{formatBytes(zfsParsed(ds.used) as number)}</span>
						<span class="r num">{formatBytes(zfsParsed(ds.available) as number)}</span>
						<span class="r num muted">{formatBytes(zfsParsed(ds.usedbysnapshots) as number)}</span>
						<span class="r num">{ratio(ds.compressratio)}</span>
						<span>
							{#if ds.encrypted}
								<span class="badge {ds.locked ? 'warn' : 'ok'}">{ds.locked ? 'locked' : 'unlocked'}</span>
							{:else}
								<span class="muted">–</span>
							{/if}
						</span>
						<span class="mono muted path" title={zfsValue(ds.mountpoint)}>{zfsValue(ds.mountpoint)}</span>
						<span class="r actions">
							{#if canWrite && ds.type === 'FILESYSTEM'}
								<button type="button" class="edit" onclick={() => (editing = { name: null, parent: name })} aria-label="New dataset below {name}" title="New dataset below {name}">+</button>
								<button type="button" class="edit" onclick={() => (editing = { name })} aria-label="Edit {name}">Edit</button>
							{:else if canWrite && ds.type === 'VOLUME'}
								<button type="button" class="edit" onclick={() => (zvol = { name })} aria-label="Manage volume {name}">Manage</button>
							{/if}
						</span>
					</div>
				{/if}
			{/each}
		</div>
		{#if total === null && !error}
			<div class="empty">Loading…</div>
		{:else if total !== null && rows.length === 0}
			<div class="empty">{searching ? `No datasets match “${query}”.` : 'No datasets.'}</div>
		{/if}
	</div>
</div>

{#if editing}
	{#key editing}
		<DatasetEditor name={editing.name} parent={editing.parent ?? ''} onclose={() => (editing = null)} oncreate={(parent) => (editing = { name: null, parent })} onmove={(name, mode) => ((editing = null), (moving = { name, mode }))} onquota={(name) => ((editing = null), (quotas = name))} />
	{/key}
{/if}

{#if quotas}
	{#key quotas}
		<DatasetQuotaDialog name={quotas} onclose={() => (quotas = null)} />
	{/key}
{/if}
{#if moving}
	{#key moving}
		<DatasetMoveDialog name={moving.name} mode={moving.mode} onclose={() => (moving = null)} />
	{/key}
{/if}

{#if zvol}
	{#key zvol}
		<ZvolDialog name={zvol.name} parent={zvol.parent ?? ''} onclose={() => (zvol = null)} />
	{/key}
{/if}

<style>
	.top {
		display: flex;
		align-items: baseline;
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
	.group {
		display: inline-flex;
		gap: 0.3rem;
	}
	.error {
		color: var(--bad);
		margin-bottom: 1rem;
	}
	.new,
	.edit,
	.group button {
		font: inherit;
		border: 1px solid var(--border);
		background: var(--panel-2);
		color: var(--text);
		border-radius: 6px;
		cursor: pointer;
	}
	.group button {
		padding: 0.25rem 0.65rem;
		font-size: 0.85rem;
	}
	.group button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.new {
		padding: 0.3rem 0.8rem;
	}
	.edit {
		padding: 0.1rem 0.55rem;
		font-size: 0.8rem;
	}
	.table {
		padding: 0;
		overflow-x: auto;
		--cols: minmax(260px, 3fr) 50px 90px 90px 90px 64px 96px minmax(160px, 2fr) 96px;
	}
	.row {
		display: grid;
		grid-template-columns: var(--cols);
		gap: 0.75rem;
		align-items: center;
		height: 34px;
		padding: 0 1rem;
		min-width: 1080px;
	}
	.head {
		font-size: 0.75rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--muted);
		border-bottom: 1px solid var(--border);
	}
	.scroller {
		height: calc(100vh - 230px);
		min-height: 300px;
		overflow-y: auto;
		overflow-x: hidden;
		min-width: 1080px;
		position: relative;
	}
	.spacer {
		position: relative;
	}
	.spacer .row {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
	}
	.spacer .row:hover {
		background: var(--panel-2);
	}
	.spacer .row.dim {
		color: var(--muted);
	}
	.r {
		text-align: right;
	}
	.name {
		display: flex;
		align-items: center;
		min-width: 0;
		white-space: nowrap;
	}
	.path {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.guide {
		flex: none;
		align-self: stretch;
		position: relative;
	}
	.guide::before {
		content: '';
		position: absolute;
		left: 9px;
		top: -1px;
		bottom: -1px;
		border-left: 1px solid color-mix(in srgb, var(--border) 80%, transparent);
	}
	.chev,
	.chev-space {
		flex: none;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
	}
	.chev {
		border: 0;
		background: transparent;
		color: var(--muted);
		border-radius: 4px;
		cursor: pointer;
		padding: 0;
	}
	.chev:hover:not(:disabled) {
		background: var(--border);
		color: var(--text);
	}
	.chev:disabled {
		cursor: default;
		opacity: 0.55;
	}
	.chev svg {
		transition: transform 0.12s ease;
	}
	.chev.open svg {
		transform: rotate(90deg);
	}
	.label {
		overflow: hidden;
		text-overflow: ellipsis;
		margin-left: 0.15rem;
	}
	.label.root {
		font-weight: 600;
	}
	.label :global(mark) {
		background: color-mix(in srgb, var(--accent) 35%, transparent);
		color: inherit;
		border-radius: 2px;
	}
	.below {
		flex: none;
		margin-left: 0.5rem;
		padding: 0 0.4rem;
		font-size: 0.72rem;
		line-height: 1.4;
		border-radius: 999px;
		background: var(--panel-2);
		color: var(--muted);
		border: 1px solid var(--border);
	}
	.actions {
		display: flex;
		gap: 0.3rem;
		justify-content: flex-end;
	}
	.empty {
		padding: 1.4rem;
		color: var(--muted);
	}
</style>
