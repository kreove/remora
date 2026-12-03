<script lang="ts">
	import { plainText } from '#lib/format.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import type { App, UpgradeSummary } from '#lib/live.ts';
	import type { Tone } from '#lib/status.ts';

	const live = getLive();

	interface Metadata {
		title?: string;
		icon?: string;
		description?: string;
		app_version?: string;
		train?: string;
		home?: string;
		changelog_url?: string;
	}
	interface Workloads {
		containers?: number;
		used_ports?: Array<{ container_port?: number; protocol?: string; host_ports?: Array<{ host_port?: number }> }>;
	}

	const meta = (app: App) => (app.metadata ?? {}) as Metadata;
	const workloads = (app: App) => (app.active_workloads ?? {}) as Workloads;

	function stateTone(state: unknown): Tone {
		switch (state) {
			case 'RUNNING':
				return 'ok';
			case 'CRASHED':
				return 'bad';
			case 'DEPLOYING':
			case 'STOPPING':
				return 'info';
			default:
				return '';
		}
	}

	/** "30293/tcp" for every published port. */
	function ports(app: App): string[] {
		return (workloads(app).used_ports ?? []).flatMap((p) =>
			(p.host_ports ?? []).map((h) => `${h.host_port ?? p.container_port}/${p.protocol ?? 'tcp'}`)
		);
	}

	function portals(app: App): Array<[string, string]> {
		const entries = Object.entries((app.portals ?? {}) as Record<string, unknown>);
		// Only http(s) links; anything else is shown nowhere.
		return entries.filter((e): e is [string, string] => typeof e[1] === 'string' && /^https?:\/\//.test(e[1]));
	}

	const upgradable = $derived(live.apps.filter((a) => a.upgrade_available).length);

	// Upgrade details, fetched on demand per app.
	let open = $state<Record<string, boolean>>({});
	let summaries = $state<Record<string, UpgradeSummary | { error: string } | 'loading'>>({});

	async function toggleSummary(name: string) {
		open[name] = !open[name];
		if (!open[name] || summaries[name]) return;
		summaries[name] = 'loading';
		try {
			const res = await fetch(`/api/apps/${encodeURIComponent(name)}/upgrade-summary`);
			if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? `HTTP ${res.status}`);
			summaries[name] = (await res.json()) as UpgradeSummary;
		} catch (err) {
			summaries[name] = { error: (err as Error).message };
		}
	}
</script>

<div class="top">
	<h1>Apps</h1>
	<span class="muted">
		{live.apps.length} installed{upgradable ? ` · ${upgradable} with an upgrade` : ''}
	</span>
</div>

<div class="grid">
	{#each live.apps as app (app.name)}
		{@const name = String(app.name)}
		{@const m = meta(app)}
		{@const summary = summaries[name]}
		<article class="panel app" id="app-{name}">
			<div class="head">
				{#if m.icon}<img src={m.icon} alt="" width="40" height="40" loading="lazy" referrerpolicy="no-referrer" />{/if}
				<div class="title">
					<h2>{m.title ?? app.name}</h2>
					<span class="muted mono small">{app.name}{app.custom_app ? ' · custom' : m.train ? ` · ${m.train}` : ''}</span>
				</div>
				<span class="badge {stateTone(app.state)}">{app.state}</span>
			</div>

			{#if m.description}<p class="muted small desc">{m.description}</p>{/if}

			<dl>
				<dt>Version</dt>
				<dd>
					{m.app_version ?? app.version}
					<span class="muted small">(chart {app.version})</span>
				</dd>
				{#if app.upgrade_available}
					<dt>Upgrade</dt>
					<dd>
						<span class="badge info">{app.latest_version} available</span>
						<button type="button" class="link" onclick={() => toggleSummary(name)} aria-expanded={!!open[name]}>
							{open[name] ? 'Hide details' : 'What’s new'}
						</button>
					</dd>
				{:else if app.image_updates_available}
					<dt>Images</dt>
					<dd><span class="badge info">newer images available</span></dd>
				{/if}
				{#if ports(app).length}
					<dt>Ports</dt>
					<dd class="mono small">{ports(app).join(', ')}</dd>
				{/if}
				<dt>Containers</dt>
				<dd>{workloads(app).containers ?? 0}</dd>
			</dl>

			{#if open[name]}
				<div class="summary">
					{#if summary === 'loading' || !summary}
						<span class="muted small">Loading upgrade details…</span>
					{:else if 'error' in summary}
						<span class="error small">Could not load upgrade details: {summary.error}</span>
					{:else}
						<div class="small">
							{summary.upgrade_human_version ?? summary.upgrade_version}
							<span class="muted">(from {app.human_version})</span>
						</div>
						{#if summary.changelog}
							<pre class="changelog">{plainText(String(summary.changelog))}</pre>
						{:else}
							<div class="muted small">
								No changelog in the catalog.
								{#if m.changelog_url}<a href={m.changelog_url} target="_blank" rel="noopener noreferrer">Release notes ↗</a>{/if}
							</div>
						{/if}
						<div class="muted small">Upgrading from Remora comes in a later step.</div>
					{/if}
				</div>
			{/if}

			{#if portals(app).length}
				<div class="links">
					{#each portals(app) as [label, href] (label)}
						<a {href} target="_blank" rel="noopener noreferrer">{label} ↗</a>
					{/each}
				</div>
			{/if}
		</article>
	{:else}
		<div class="panel empty">No apps installed.</div>
	{/each}
</div>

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
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
		gap: 1rem;
	}
	.app {
		display: grid;
		gap: 0.7rem;
		align-content: start;
		scroll-margin-top: 5rem;
	}
	.app:target {
		border-color: var(--accent);
	}
	.head {
		display: flex;
		gap: 0.75rem;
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
	.title h2 {
		margin: 0;
		font-size: 1rem;
		text-transform: none;
		letter-spacing: 0;
		color: var(--text);
	}
	.desc {
		margin: 0;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}
	.small {
		font-size: 0.82rem;
	}
	dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.35rem 1rem;
		margin: 0;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
		display: flex;
		gap: 0.5rem;
		align-items: baseline;
		flex-wrap: wrap;
	}
	.link {
		all: unset;
		cursor: pointer;
		color: var(--accent);
		font-size: 0.82rem;
	}
	.link:hover {
		text-decoration: underline;
	}
	.link:focus-visible {
		outline: 2px solid var(--accent);
	}
	.summary {
		display: grid;
		gap: 0.4rem;
		padding: 0.7rem;
		border-radius: 6px;
		background: var(--panel-2);
	}
	.changelog {
		margin: 0;
		max-height: 220px;
		overflow: auto;
		white-space: pre-wrap;
		font-family: var(--mono);
		font-size: 0.78rem;
	}
	.links {
		display: flex;
		gap: 1rem;
		border-top: 1px solid var(--border);
		padding-top: 0.6rem;
	}
	.error {
		color: var(--bad);
	}
</style>
