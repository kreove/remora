<script lang="ts">
	import { href } from '#lib/href.ts';
	import { onMount } from 'svelte';
	import type { CatalogEntry } from '#lib/catalog.ts';
	import { getLive } from '#lib/live.svelte.ts';

	const live = getLive();
	const LIMIT = 60;

	let apps = $state<CatalogEntry[] | null>(null);
	let error = $state<string | null>(null);
	let query = $state('');
	let train = $state('');
	let category = $state('');

	onMount(async () => {
		try {
			const res = await fetch('/api/catalog');
			if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? `HTTP ${res.status}`);
			apps = ((await res.json()) as { apps: CatalogEntry[] }).apps;
		} catch (err) {
			error = (err as Error).message;
		}
	});

	const trains = $derived([...new Set((apps ?? []).map((a) => a.train))].sort());
	const categories = $derived([...new Set((apps ?? []).flatMap((a) => a.categories))].sort());
	const installedNames = $derived(new Set(live.apps.map((a) => String(a.name))));

	const matches = $derived.by(() => {
		const q = query.trim().toLowerCase();
		return (apps ?? []).filter(
			(a) =>
				(!train || a.train === train) &&
				(!category || a.categories.includes(category)) &&
				(!q || a.title.toLowerCase().includes(q) || a.name.includes(q) || a.description.toLowerCase().includes(q))
		);
	});
</script>

<div class="top">
	<h1>Install an app</h1>
	<a href={href('/apps')}>← Apps</a>
</div>

{#if !live.connection.writes.enabled}
	<p class="panel muted small">Changes are turned off right now ({live.connection.writes.reason ?? 'no write connection'}), so nothing can be installed.</p>
{/if}

{#if error}
	<p class="panel error" role="alert">Could not read the catalog: {error}</p>
{:else if !apps}
	<p class="muted">Loading the catalog…</p>
{:else}
	<div class="filters">
		<input type="search" placeholder="Search {apps.length} apps…" bind:value={query} aria-label="Search the catalog" />
		<select bind:value={train} aria-label="Train">
			<option value="">All trains</option>
			{#each trains as t (t)}<option value={t}>{t}</option>{/each}
		</select>
		<select bind:value={category} aria-label="Category">
			<option value="">All categories</option>
			{#each categories as c (c)}<option value={c}>{c}</option>{/each}
		</select>
		<span class="muted small">{matches.length} match{matches.length === 1 ? '' : 'es'}{matches.length > LIMIT ? `, showing ${LIMIT}` : ''}</span>
	</div>

	<div class="grid">
		{#each matches.slice(0, LIMIT) as a (a.train + '/' + a.name)}
			<a class="panel card" href={href(`/apps/install/${a.train}/${a.name}`)}>
				<div class="head">
					{#if a.icon}<img src={a.icon} alt="" width="36" height="36" loading="lazy" referrerpolicy="no-referrer" />{/if}
					<div class="title">
						<strong>{a.title}</strong>
						<span class="muted mono small">{a.name} · {a.train} · {a.humanVersion}</span>
					</div>
					{#if installedNames.has(a.name) || a.installed}<span class="badge info">installed</span>{/if}
				</div>
				<p class="muted small desc">{a.description}</p>
				{#if a.categories.length}<span class="muted small">{a.categories.join(', ')}</span>{/if}
			</a>
		{:else}
			<div class="panel empty">Nothing in the catalog matches.</div>
		{/each}
	</div>
{/if}

<style>
	.top {
		display: flex;
		align-items: baseline;
		gap: 1rem;
		margin-bottom: 1rem;
	}
	.top h1 {
		margin: 0;
	}
	.filters {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem;
		align-items: center;
		margin-bottom: 1rem;
	}
	.filters input {
		flex: 1;
		min-width: 14rem;
	}
	select {
		font: inherit;
		color: inherit;
		background: var(--panel);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.45rem 0.6rem;
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
		gap: 0.8rem;
	}
	.card {
		display: grid;
		gap: 0.5rem;
		align-content: start;
		text-decoration: none;
		color: inherit;
	}
	.card:hover {
		border-color: var(--accent);
	}
	.head {
		display: flex;
		gap: 0.7rem;
		align-items: center;
	}
	.head img {
		border-radius: 8px;
		background: var(--panel-2);
		object-fit: contain;
	}
	.title {
		flex: 1;
		min-width: 0;
		display: grid;
	}
	.desc {
		margin: 0;
		display: -webkit-box;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}
	.error {
		color: var(--bad);
	}
</style>
