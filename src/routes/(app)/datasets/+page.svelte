<script lang="ts">
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import DatasetEditor from '#lib/components/DatasetEditor.svelte';
	import { formatBytes, zfsParsed, zfsValue } from '#lib/format.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import type { Dataset, DatasetPageResponse } from '#lib/live.ts';
	import { getViewer } from '#lib/viewer.ts';

	const live = getLive();
	const viewer = getViewer();
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);
	/** The editor: a dataset to change (name), or a new one below `parent` (name null). */
	let editing = $state<{ name: string | null; parent?: string } | null>(null);

	const ROW_HEIGHT = 34;
	const PAGE_SIZE = 200;
	const OVERSCAN = 12;

	let search = $state(page.url.searchParams.get('q') ?? '');
	let query = $state(untrack(() => search));
	let total = $state<number | null>(null);
	let pages = $state.raw(new Map<number, Dataset[]>());
	let error = $state<string | null>(null);
	let scrollTop = $state(0);
	let viewport = $state(600);
	let scroller: HTMLDivElement | undefined = $state();

	const inFlight = new Set<number>();
	let generation = 0;

	const first = $derived(Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN));
	const last = $derived(Math.min((total ?? 0) - 1, Math.ceil((scrollTop + viewport) / ROW_HEIGHT) + OVERSCAN));
	const visible = $derived(last >= first ? Array.from({ length: last - first + 1 }, (_, i) => first + i) : []);

	async function loadPage(index: number): Promise<void> {
		if (pages.has(index) || inFlight.has(index)) return;
		inFlight.add(index);
		const gen = generation;
		try {
			const params = new URLSearchParams({ offset: String(index * PAGE_SIZE), limit: String(PAGE_SIZE) });
			if (query) params.set('q', query);
			const res = await fetch(`/api/datasets?${params}`);
			if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? `HTTP ${res.status}`);
			const body = (await res.json()) as DatasetPageResponse;
			if (gen !== generation) return;
			total = body.total;
			pages = new Map(pages).set(index, body.rows);
			error = null;
		} catch (err) {
			if (gen === generation) error = (err as Error).message;
		} finally {
			inFlight.delete(index);
		}
	}

	// New search or a dataset change pushed by TrueNAS: start over from the first page.
	$effect(() => {
		void query;
		void live.datasetsVersion;
		untrack(() => {
			generation++;
			inFlight.clear();
			pages = new Map();
			total = null;
			void loadPage(0);
		});
	});

	// Fetch the pages that cover the visible rows.
	$effect(() => {
		if (total === null || last < first) return;
		const from = Math.floor(first / PAGE_SIZE);
		const to = Math.floor(last / PAGE_SIZE);
		untrack(() => {
			for (let p = from; p <= to; p++) void loadPage(p);
		});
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
		}, 250);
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

	function rowAt(i: number): Dataset | undefined {
		return pages.get(Math.floor(i / PAGE_SIZE))?.[i % PAGE_SIZE];
	}

	function depth(name: string): number {
		return name.split('/').length - 1;
	}

	function leaf(name: string): string {
		return query ? name : (name.split('/').at(-1) ?? name);
	}

	function ratio(prop: unknown): string {
		const v = zfsValue(prop);
		return v === '–' || v.endsWith('x') ? v : `${v}x`;
	}
</script>

<div class="top">
	<h1>Datasets</h1>
	<input type="search" bind:value={search} placeholder="Filter by name…" aria-label="Filter datasets by name" />
	{#if canWrite}<button type="button" class="new" onclick={() => (editing = { name: null, parent: query && total === 1 ? (rowAt(0)?.name as string) : '' })}>New dataset</button>{/if}
	<span class="muted num">{total === null ? (error ? '' : 'Loading…') : `${total.toLocaleString()} datasets`}</span>
</div>

{#if error}<div class="panel error">Could not load datasets: {error}</div>{/if}

<div class="table panel" role="table" aria-rowcount={total ?? undefined}>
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
	<div
		class="scroller"
		bind:this={scroller}
		bind:clientHeight={viewport}
		onscroll={(e) => (scrollTop = e.currentTarget.scrollTop)}
	>
		<div class="spacer" style:height="{(total ?? 0) * ROW_HEIGHT}px" role="rowgroup">
			{#each visible as i (i)}
				{@const ds = rowAt(i)}
				<div class="row" role="row" aria-rowindex={i + 1} style:transform="translateY({i * ROW_HEIGHT}px)">
					{#if ds}
						{@const name = String(ds.name)}
						<span class="name" title={name} style:padding-left="{query ? 0 : depth(name) * 16}px">
							<span class:root={depth(name) === 0}>{leaf(name)}</span>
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
						<span class="r">
							{#if canWrite && ds.type === 'FILESYSTEM'}
								<button type="button" class="edit" onclick={() => (editing = { name })} aria-label="Edit {name}">Edit</button>
							{/if}
						</span>
					{:else}
						<span class="skeleton"></span>
					{/if}
				</div>
			{/each}
		</div>
		{#if total === 0}<div class="empty">No datasets{query ? ` match “${query}”` : ''}.</div>{/if}
	</div>
</div>

{#if editing}
	{#key editing}
		<DatasetEditor name={editing.name} parent={editing.parent ?? ''} onclose={() => (editing = null)} oncreate={(parent) => (editing = { name: null, parent })} />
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
	.error {
		color: var(--bad);
		margin-bottom: 1rem;
	}
	.new,
	.edit {
		font: inherit;
		border: 1px solid var(--border);
		background: var(--panel-2);
		color: var(--text);
		border-radius: 6px;
		cursor: pointer;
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
		--cols: minmax(240px, 3fr) 50px 90px 90px 90px 64px 96px minmax(160px, 2fr) 56px;
	}
	.row {
		display: grid;
		grid-template-columns: var(--cols);
		gap: 0.75rem;
		align-items: center;
		height: 34px;
		padding: 0 1rem;
		min-width: 1040px;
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
		min-width: 1040px;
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
	.r {
		text-align: right;
	}
	.name,
	.path {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.root {
		font-weight: 600;
	}
	.skeleton {
		grid-column: 1 / -1;
		height: 10px;
		border-radius: 4px;
		background: linear-gradient(90deg, var(--panel-2), var(--border), var(--panel-2));
		background-size: 200% 100%;
		animation: shimmer 1.2s linear infinite;
	}
	@keyframes shimmer {
		to {
			background-position: -200% 0;
		}
	}
</style>
