<script lang="ts">
	import { href } from '#lib/href.ts';
	import { appMounts, isInternalMount } from '#lib/app-mounts.ts';
	import { plainText } from '#lib/format.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import type { App, UpgradeSummary } from '#lib/live.ts';
	import type { Tone } from '#lib/status.ts';
	import { getViewer } from '#lib/viewer.ts';
	import { postJson } from '#lib/write.ts';

	const live = getLive();
	const viewer = getViewer();

	/** Controls show only for admins while changes are possible; the server checks again. */
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);

	type Action = 'start' | 'stop' | 'upgrade' | 'restart' | 'update-images' | 'rollback' | 'delete';
	const VERB: Record<Action, string> = {
		start: 'Starting',
		stop: 'Stopping',
		upgrade: 'Upgrading',
		restart: 'Restarting',
		'update-images': 'Updating images',
		rollback: 'Rolling back',
		delete: 'Deleting'
	};
	// The action each card last started, and its job (progress comes from the job tray's events).
	let actions = $state<Record<string, { action: Action; jobId: number | null; error?: string }>>({});
	let confirmUpgrade = $state<Record<string, boolean>>({});
	let snapshotFirst = $state<Record<string, boolean>>({});

	async function run(name: string, action: Action, body?: unknown) {
		actions[name] = { action, jobId: null };
		const result = await postJson<{ jobId: number | null }>(`/api/apps/${encodeURIComponent(name)}/${action}`, body);
		if (result.ok) actions[name] = { action, jobId: result.data.jobId };
		else actions[name] = { action, jobId: null, error: result.message };
	}

	function stop(app: App) {
		const name = String(app.name);
		if (!confirm(`Stop ${meta(app).title ?? name}? Its services go offline until it is started again.`)) return;
		void run(name, 'stop');
	}

	function restart(app: App) {
		const name = String(app.name);
		if (!confirm(`Restart ${meta(app).title ?? name}? It redeploys with the same settings and is unavailable for a short while.`)) return;
		void run(name, 'restart');
	}

	function updateImages(app: App) {
		const name = String(app.name);
		if (!confirm(`Pull newer images for ${meta(app).title ?? name} and restart it on them? The version and settings stay the same.`)) return;
		void run(name, 'update-images');
	}

	// Roll back: the versions TrueNAS lists, read when the panel opens.
	let rollbackOpen = $state<Record<string, boolean>>({});
	let rollbackVersions = $state<Record<string, string[] | { error: string } | 'loading'>>({});
	let rollbackChoice = $state<Record<string, string>>({});
	let rollbackSnapshot = $state<Record<string, boolean>>({});

	async function toggleRollback(app: App) {
		const name = String(app.name);
		rollbackOpen[name] = !rollbackOpen[name];
		if (!rollbackOpen[name]) return;
		rollbackVersions[name] = 'loading';
		try {
			const res = await fetch(`/api/apps/${encodeURIComponent(name)}/rollback-versions`);
			if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? `HTTP ${res.status}`);
			const versions = ((await res.json()) as { versions: string[] }).versions;
			rollbackVersions[name] = versions;
			rollbackChoice[name] = versions[0] ?? '';
		} catch (err) {
			rollbackVersions[name] = { error: (err as Error).message };
		}
	}

	function rollback(app: App) {
		const name = String(app.name);
		const version = rollbackChoice[name];
		if (!version) return;
		rollbackOpen[name] = false;
		void run(name, 'rollback', { version, snapshot: rollbackSnapshot[name] ?? true });
	}

	// Delete: a stopped app only, name typed again; what is removed beyond the app itself is the user's choice.
	let deleteOpen = $state<Record<string, boolean>>({});
	let deleteTyped = $state<Record<string, string>>({});
	let deleteImages = $state<Record<string, boolean>>({});
	let deleteData = $state<Record<string, boolean>>({});
	// A deleted app's card is gone, so its progress is kept here.
	let removals = $state<Array<{ name: string; jobId: number | null; error?: string }>>([]);

	async function remove(app: App) {
		const name = String(app.name);
		const body = { confirm: deleteTyped[name] ?? '', removeImages: deleteImages[name] ?? false, removeData: deleteData[name] ?? false };
		deleteOpen[name] = false;
		const entry = { name, jobId: null as number | null, error: undefined as string | undefined };
		removals.push(entry);
		const result = await postJson<{ jobId: number | null }>(`/api/apps/${encodeURIComponent(name)}/delete`, body);
		const row = removals.find((r) => r.name === name);
		if (row) {
			if (result.ok) row.jobId = result.data.jobId;
			else row.error = result.message;
		}
	}

	const removalJob = (jobId: number | null) => (jobId == null ? undefined : live.jobs.find((j) => Number(j.id) === jobId));

	function upgrade(name: string, version: string) {
		confirmUpgrade[name] = false;
		void run(name, 'upgrade', { version, snapshot: snapshotFirst[name] ?? true });
	}

	/** The job behind a card's last action, if the job tray knows it. */
	function jobOf(name: string) {
		const id = actions[name]?.jobId;
		return id == null ? undefined : live.jobs.find((j) => Number(j.id) === id);
	}

	function jobPercent(job: ReturnType<typeof jobOf>): number | null {
		const p = (job?.progress as { percent?: unknown } | null | undefined)?.percent;
		return typeof p === 'number' ? p : null;
	}

	const busy = (app: App) => app.state === 'DEPLOYING' || app.state === 'STOPPING' || ['RUNNING', 'WAITING'].includes(String(jobOf(String(app.name))?.state ?? ''));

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

	// Upgrade details, fetched on demand per app and version (an upgrade makes them stale).
	let open = $state<Record<string, boolean>>({});
	let summaries = $state<Record<string, UpgradeSummary | { error: string } | 'loading'>>({});

	const summaryKey = (app: App) => `${app.name}@${app.version}`;

	async function toggleSummary(app: App) {
		const name = String(app.name);
		const key = summaryKey(app);
		open[name] = !open[name];
		if (!open[name] || summaries[key]) return;
		summaries[key] = 'loading';
		try {
			const res = await fetch(`/api/apps/${encodeURIComponent(name)}/upgrade-summary`);
			if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? `HTTP ${res.status}`);
			summaries[key] = (await res.json()) as UpgradeSummary;
		} catch (err) {
			summaries[key] = { error: (err as Error).message };
		}
	}
</script>

<div class="top">
	<h1>Apps</h1>
	<span class="muted">
		{live.apps.length} installed{upgradable ? ` · ${upgradable} with an upgrade` : ''}
	</span>
	<span class="links">
		<a href={href('/apps/settings')}>Settings</a>
		{#if canWrite}<a href={href('/apps/install')}>Install an app…</a>{/if}
	</span>
</div>

{#each removals as r, i (i)}
	{@const job = removalJob(r.jobId)}
	<p class="progress small panel" role="status">
		{#if r.error}
			<span class="error">Deleting {r.name} failed: {r.error}</span>
		{:else if job?.state === 'SUCCESS'}
			<span class="ok">{r.name} was deleted.</span>
		{:else if job?.state === 'FAILED' || job?.state === 'ABORTED'}
			<span class="error">Deleting {r.name} failed{job.error ? `: ${job.error}` : '.'}</span>
		{:else}
			<span>Deleting {r.name}…</span>
		{/if}
	</p>
{/each}

<div class="grid">
	{#each live.apps as app (app.name)}
		{@const name = String(app.name)}
		{@const m = meta(app)}
		{@const summary = summaries[summaryKey(app)]}
		<article class="panel app" id="app-{name}">
			<div class="head">
				{#if m.icon}<img src={m.icon} alt="" width="40" height="40" loading="lazy" referrerpolicy="no-referrer" />{/if}
				<div class="title">
					<h2>{m.title ?? app.name}</h2>
					<span class="muted mono small">{app.name}{app.custom_app ? ' · custom' : m.train ? ` · ${m.train}` : ''}</span>
				</div>
				<span class="badge {stateTone(app.state)}">{app.state}</span>
			</div>

			{#if canWrite}
				<div class="actions">
					{#if app.state === 'RUNNING'}
						<button type="button" onclick={() => stop(app)} disabled={busy(app)}>Stop</button>
					{:else if app.state === 'STOPPED' || app.state === 'CRASHED'}
						<button type="button" class="primary" onclick={() => run(name, 'start')} disabled={busy(app)}>Start</button>
					{/if}
					{#if app.state === 'RUNNING' || app.state === 'CRASHED'}
						<button type="button" onclick={() => restart(app)} disabled={busy(app)}>Restart</button>
					{/if}
					{#if app.state === 'RUNNING' && app.image_updates_available}
						<button type="button" onclick={() => updateImages(app)} disabled={busy(app)}>Update images…</button>
					{/if}
					{#if !app.custom_app && ['RUNNING', 'STOPPED', 'CRASHED'].includes(String(app.state))}
						<button type="button" class="link" onclick={() => toggleRollback(app)} aria-expanded={!!rollbackOpen[name]} disabled={busy(app)}>Roll back…</button>
					{/if}
					{#if !app.custom_app && app.state === 'STOPPED'}
						<button type="button" class="danger-link" onclick={() => (deleteOpen[name] = !deleteOpen[name])} aria-expanded={!!deleteOpen[name]} disabled={busy(app)}>Delete…</button>
					{/if}
				</div>

				{#if rollbackOpen[name]}
					{@const versions = rollbackVersions[name]}
					<div class="confirm">
						{#if versions === 'loading' || !versions}
							<span class="muted small">Loading earlier versions…</span>
						{:else if !Array.isArray(versions)}
							<span class="error small">Could not load versions: {versions.error}</span>
						{:else if versions.length === 0}
							<span class="muted small">TrueNAS lists no earlier version of {name} to go back to.</span>
						{:else}
							<p class="small">
								Go back from chart version {app.version} to an earlier one. The app restarts and is unavailable meanwhile. Its newer data
								may not work with the older version, so keep the snapshot unless you are sure.
							</p>
							<label class="small">
								Chart version
								<select bind:value={rollbackChoice[name]}>
									{#each versions as v (v)}<option value={v}>{v}</option>{/each}
								</select>
							</label>
							<label class="check small">
								<input type="checkbox" checked={rollbackSnapshot[name] ?? true} onchange={(e) => (rollbackSnapshot[name] = e.currentTarget.checked)} />
								Snapshot before rolling back
							</label>
							<div class="buttons">
								<button type="button" onclick={() => (rollbackOpen[name] = false)}>Cancel</button>
								<button type="button" class="primary" onclick={() => rollback(app)} disabled={busy(app) || !rollbackChoice[name]}>Roll back</button>
							</div>
						{/if}
					</div>
				{/if}

				{#if deleteOpen[name] && app.state === 'STOPPED'}
					<div class="confirm" role="alert">
						<p class="small">
							<strong>Delete {m.title ?? name}?</strong> The app is removed from TrueNAS and can't be started again; installing it again
							gives a fresh app. Folders on your pools that it mounted are never touched.
						</p>
						<label class="check small">
							<input type="checkbox" checked={deleteData[name] ?? false} onchange={(e) => (deleteData[name] = e.currentTarget.checked)} />
							Also delete the app's own storage (its settings and data volumes kept by TrueNAS). TrueNAS may refuse if it holds data.
						</label>
						<label class="check small">
							<input type="checkbox" checked={deleteImages[name] ?? false} onchange={(e) => (deleteImages[name] = e.currentTarget.checked)} />
							Also remove its downloaded images
						</label>
						<label class="small">
							Type <span class="mono">{name}</span> to confirm
							<input type="text" autocomplete="off" spellcheck="false" placeholder={name} bind:value={deleteTyped[name]} />
						</label>
						<div class="buttons">
							<button type="button" onclick={() => ((deleteOpen[name] = false), (deleteTyped[name] = ''))}>Keep it</button>
							<button type="button" class="danger" onclick={() => remove(app)} disabled={busy(app) || (deleteTyped[name] ?? '') !== name}>Delete app</button>
						</div>
					</div>
				{/if}
			{/if}

			{#if actions[name]}
				{@const act = actions[name]}
				{@const job = jobOf(name)}
				<div class="progress small" role="status">
					{#if act.error}
						<span class="error">{VERB[act.action]} failed: {act.error}</span>
					{:else if job?.state === 'SUCCESS'}
						<span class="ok">{VERB[act.action]} finished.</span>
					{:else if job?.state === 'FAILED' || job?.state === 'ABORTED'}
						<span class="error">{VERB[act.action]} failed{job.error ? `: ${job.error}` : '.'}</span>
					{:else}
						<span>{VERB[act.action]}…{jobPercent(job) !== null ? ` ${jobPercent(job)}%` : ''}</span>
						{#if (job?.progress as { description?: string } | null)?.description}
							<span class="muted">{(job?.progress as { description?: string }).description}</span>
						{/if}
						<div class="bar"><span style:width="{jobPercent(job) ?? 0}%"></span></div>
					{/if}
				</div>
			{/if}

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
						<button type="button" class="link" onclick={() => toggleSummary(app)} aria-expanded={!!open[name]}>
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

			{#if appMounts(app).length}
				{@const mounts = appMounts(app)}
				{@const data = mounts.filter((x) => !isInternalMount(x))}
				<details class="storage">
					<summary class="small">
						Storage: {data.length} host path{data.length === 1 ? '' : 's'}{mounts.length > data.length ? ` · ${mounts.length - data.length} internal` : ''}
					</summary>
					<ul class="mounts small">
						{#each mounts as mt (mt.source + mt.destination)}
							<li class:internal={isInternalMount(mt)}>
								<span class="mono">{mt.type === 'volume' ? 'Docker volume' : mt.source}</span>
								<span class="muted">→ <span class="mono">{mt.destination}</span>{mt.mode ? ` (${mt.mode})` : ''}{mt.services.length ? ` · ${mt.services.join(', ')}` : ''}</span>
							</li>
						{/each}
					</ul>
					{#if data.some((x) => x.source === '/mnt' || /^\/mnt\/[^/]+$/.test(x.source))}
						<p class="muted small">A whole pool is mounted: the app sees every dataset on it and keeps its own copy of each one that was mounted when it started.</p>
					{/if}
				</details>
			{/if}

			{#if open[name] && app.upgrade_available}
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
						{#if canWrite}
							{#if confirmUpgrade[name]}
								<div class="confirm">
									<p class="small">
										Upgrade to {summary.upgrade_human_version ?? summary.upgrade_version}? The app restarts and is unavailable
										while it upgrades.
									</p>
									<label class="check small">
										<input type="checkbox" checked={snapshotFirst[name] ?? true} onchange={(e) => (snapshotFirst[name] = e.currentTarget.checked)} />
										Snapshot its host-path volumes first, so the data can be rolled back
									</label>
									<div class="buttons">
										<button type="button" onclick={() => (confirmUpgrade[name] = false)}>Cancel</button>
										<button type="button" class="primary" onclick={() => upgrade(name, String(summary.upgrade_version))} disabled={busy(app)}>
											Upgrade
										</button>
									</div>
								</div>
							{:else}
								<div>
									<button type="button" class="primary" onclick={() => (confirmUpgrade[name] = true)} disabled={busy(app)}>
										Upgrade to {summary.upgrade_human_version ?? summary.upgrade_version}…
									</button>
								</div>
							{/if}
						{/if}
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
	.links {
		margin-left: auto;
		display: flex;
		gap: 1rem;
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
	.ok {
		color: var(--ok);
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}
	button {
		font: inherit;
		font-size: 0.85rem;
		padding: 0.35rem 0.8rem;
		border-radius: 6px;
		border: 1px solid var(--border);
		background: var(--panel-2);
		color: var(--text);
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.55;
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
	button.danger-link {
		all: unset;
		cursor: pointer;
		color: var(--bad);
		font-size: 0.82rem;
	}
	button.link {
		all: unset;
		cursor: pointer;
		color: var(--accent);
		font-size: 0.82rem;
	}
	.progress {
		display: grid;
		gap: 0.3rem;
		padding: 0.55rem 0.7rem;
		border-radius: 6px;
		background: var(--panel-2);
	}
	.confirm {
		display: grid;
		gap: 0.5rem;
		padding: 0.6rem;
		border-radius: 6px;
		border: 1px solid var(--border);
	}
	.confirm p {
		margin: 0;
	}
	.check {
		display: flex;
		gap: 0.45rem;
		align-items: flex-start;
	}
	.storage summary {
		cursor: pointer;
		color: var(--muted);
	}
	.mounts {
		list-style: none;
		margin: 0.4rem 0 0;
		padding: 0;
		display: grid;
		gap: 0.3rem;
		word-break: break-all;
	}
	.mounts .internal {
		opacity: 0.6;
	}
	.buttons {
		display: flex;
		gap: 0.5rem;
		justify-content: flex-end;
	}
</style>
