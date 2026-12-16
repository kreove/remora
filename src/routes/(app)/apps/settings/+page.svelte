<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import AppsDialog, { type Dlg } from '#lib/components/AppsDialog.svelte';
	import {
		addressPoolsProblem,
		cidrV6Problem,
		dockerChanged,
		mirrorsProblem,
		MAX_MIRRORS,
		MAX_POOLS,
		RESTARTING_FIELDS,
		SETTLED_STATES,
		type AddressPool,
		type RegistryMirror
	} from '#lib/apps-settings.ts';
	import { formatBytes, formatDateTime, formatRelative } from '#lib/format.ts';
	import { href } from '#lib/href.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import { getViewer } from '#lib/viewer.ts';
	import { postJson } from '#lib/write.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const s = $derived(data.settings);
	let loading = $state(false);

	const live = getLive();
	const viewer = getViewer();
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);

	async function refresh(): Promise<void> {
		loading = true;
		try {
			await invalidateAll();
		} finally {
			loading = false;
		}
	}

	// While Docker is starting, stopping or moving apps, look again every few seconds.
	const busyState = $derived(!!s?.status && !(SETTLED_STATES as readonly string[]).includes(s.status.state));
	$effect(() => {
		if (!busyState) return;
		const t = setInterval(() => void invalidateAll(), 4000);
		return () => clearInterval(t);
	});

	let dlg = $state<Dlg | null>(null);
	async function closed(changed: boolean): Promise<void> {
		dlg = null;
		if (changed) {
			resetForm();
			await refresh();
		}
	}

	// ---- the Docker settings form ----
	let updates = $state(false);
	let pools = $state<AddressPool[]>([]);
	let cidrV6 = $state('');
	let mirrors = $state<RegistryMirror[]>([]);
	let acceptRestart = $state(false);
	let saving = $state(false);
	let formMessage = $state<string | null>(null);
	let formDone = $state<string | null>(null);

	function resetForm(): void {
		const d = s?.settings;
		updates = d?.enableImageUpdates ?? false;
		pools = (d?.addressPools ?? []).map((p) => ({ ...p }));
		cidrV6 = d?.cidrV6 ?? '';
		mirrors = (d?.registryMirrors ?? []).map((m) => ({ ...m }));
		acceptRestart = false;
	}
	$effect(() => {
		// Fill the form once the data is there (and again after a reload that changed it).
		void s?.settings;
		resetForm();
	});

	const draft = $derived({ enableImageUpdates: updates, addressPools: pools, cidrV6, registryMirrors: mirrors });
	const changed = $derived(s?.settings ? dockerChanged(s.settings, draft) : []);
	const restarting = $derived(changed.filter((c) => RESTARTING_FIELDS.includes(c)));
	const running = $derived(s?.status?.state === 'RUNNING');
	const formProblem = $derived.by((): string | null => {
		if (!s?.settings) return 'The settings could not be read.';
		if (busyState) return `Docker is ${s.status?.state.toLowerCase()}: wait until it has finished.`;
		const why = addressPoolsProblem(pools) ?? (cidrV6.trim() ? cidrV6Problem(cidrV6) : 'The IPv6 network can not be empty.') ?? mirrorsProblem(mirrors);
		if (why) return why;
		if (!changed.length) return 'Nothing is changed yet.';
		if (restarting.length && running && !acceptRestart) return 'Tick the box to say Docker may restart.';
		return null;
	});

	async function saveForm(e: SubmitEvent) {
		e.preventDefault();
		if (formProblem) return;
		saving = true;
		formMessage = null;
		formDone = null;
		const r = await postJson('/api/apps/settings', {
			action: 'docker-settings',
			enableImageUpdates: updates,
			addressPools: pools.map((p) => ({ base: p.base.trim(), size: Number(p.size) })),
			cidrV6: cidrV6.trim(),
			registryMirrors: mirrors.map((m) => ({ url: m.url.trim(), insecure: m.insecure })),
			acceptRestart
		});
		saving = false;
		if (!r.ok) {
			formMessage = r.message;
			return;
		}
		formDone = 'Saved. TrueNAS applies it in the background.';
		await refresh();
	}

	// ---- catalog trains ----
	let trains = $state<string[]>([]);
	let trainBusy = $state(false);
	let trainMessage = $state<string | null>(null);
	$effect(() => {
		trains = [...(s?.catalog?.preferred ?? [])];
	});
	const trainsChanged = $derived(!!s?.catalog && (trains.length !== s.catalog.preferred.length || trains.some((t) => !s.catalog!.preferred.includes(t))));

	async function saveTrains() {
		trainBusy = true;
		trainMessage = null;
		const r = await postJson('/api/apps/settings', { action: 'catalog-trains', trains });
		trainBusy = false;
		if (!r.ok) trainMessage = r.message;
		else {
			trainMessage = 'Saved.';
			await refresh();
		}
	}
	async function syncCatalog() {
		trainBusy = true;
		trainMessage = null;
		const r = await postJson('/api/apps/settings', { action: 'catalog-sync' });
		trainBusy = false;
		trainMessage = r.ok ? 'Syncing the catalog. The Jobs tray shows when it is done.' : r.message;
	}

	const STATE_TONE: Record<string, string> = { RUNNING: 'ok', STOPPED: '', UNCONFIGURED: '', FAILED: 'bad', MIGRATION_FAILED: 'bad' };
	const day = (at: number | null) => (at === null ? '–' : new Date(at).toISOString().slice(0, 10));
</script>

<header class="page-head">
	<div>
		<h1>Apps settings</h1>
		<p class="muted small">How TrueNAS runs apps: the pool they live on, Docker's networks and mirrors, the catalog, and the container images and registries. <a href={href('/apps')}>Back to the apps</a>.</p>
	</div>
	<div class="actions">
		{#if s}<span class="muted small" title={formatDateTime(s.readAt)}>Read {formatRelative(s.readAt)}</span>{/if}
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

{#if data.problem}<p class="panel error" role="alert">Could not read the apps settings: {data.problem}</p>{/if}

{#if s}
	{#each s.problems as p (p)}<p class="panel error" role="alert">{p}</p>{/each}

	<section class="panel block" aria-label="Docker service">
		<div class="sec-head">
			<h2>Apps pool</h2>
			{#if canWrite && s.settings}
				<span class="btns">
					<button type="button" onclick={() => (dlg = { kind: 'pool' })} disabled={busyState || s.pools.length === 0 || (s.settings.pool !== null && s.pools.filter((p) => p !== s.settings!.pool).length === 0)}>{s.settings.pool === null ? 'Choose pool…' : 'Change pool…'}</button>
					{#if s.settings.pool !== null}<button type="button" onclick={() => (dlg = { kind: 'unset-pool' })} disabled={busyState}>Unset pool…</button>{/if}
				</span>
			{/if}
		</div>
		<dl>
			<dt>Docker</dt>
			<dd>
				{#if s.status}<span class="badge {STATE_TONE[s.status.state] ?? 'warn'}">{s.status.state.toLowerCase().replace('_', ' ')}</span>{#if s.status.description} <span class="muted small">{s.status.description}</span>{/if}{:else}–{/if}
			</dd>
			<dt>Pool</dt>
			<dd class="mono">{s.settings?.pool ?? 'none chosen'}{#if s.settings?.dataset} <span class="muted small">({s.settings.dataset})</span>{/if}</dd>
			<dt>Space left for apps</dt>
			<dd>{s.spaceAvailable !== null ? formatBytes(s.spaceAvailable) : '–'}</dd>
			<dt>Installed apps</dt>
			<dd>{s.apps.length}</dd>
		</dl>
		{#if s.settings && s.settings.pool === null}
			<p class="muted small">No pool is chosen, so no app can be installed or run. {canWrite ? 'Choose the pool that should hold them.' : 'An administrator can choose one.'}</p>
		{/if}
	</section>

	{#if s.settings}
		<section class="panel block" aria-label="Docker settings">
			<h2>Docker settings</h2>
			<form onsubmit={saveForm} class="form">
				<fieldset disabled={!canWrite}>
					<label class="check"><input type="checkbox" bind:checked={updates} /><span>Check for Docker image updates</span></label>

					<div class="group">
						<div class="sec-head">
							<strong>Address pools</strong>
							{#if canWrite && pools.length < MAX_POOLS}<button type="button" onclick={() => (pools = [...pools, { base: '', size: 24 }])}>Add</button>{/if}
						</div>
						<p class="muted small">The networks Docker hands to apps and containers. A pool is a network like 172.17.0.0/12 and the size of each network cut from it.</p>
						{#each pools as p, i (i)}
							<div class="row">
								<label>Base<input type="text" bind:value={p.base} autocomplete="off" spellcheck="false" class="mono" placeholder="172.17.0.0/12" /></label>
								<label>Size<input type="number" bind:value={p.size} min="1" max="128" class="size" /></label>
								{#if canWrite}<button type="button" class="x" aria-label="Remove address pool {p.base}" onclick={() => (pools = pools.filter((_, j) => j !== i))}>Remove</button>{/if}
							</div>
						{:else}
							<p class="muted small">No address pools.</p>
						{/each}
					</div>

					<label>
						IPv6 network
						<input type="text" bind:value={cidrV6} autocomplete="off" spellcheck="false" class="mono" placeholder="fdd0::/64" />
					</label>

					<div class="group">
						<div class="sec-head">
							<strong>Registry mirrors</strong>
							{#if canWrite && mirrors.length < MAX_MIRRORS}<button type="button" onclick={() => (mirrors = [...mirrors, { url: '', insecure: false }])}>Add</button>{/if}
						</div>
						{#each mirrors as m, i (i)}
							<div class="row">
								<label>Address<input type="text" bind:value={m.url} autocomplete="off" spellcheck="false" placeholder="https://mirror.example.com" /></label>
								<label class="check"><input type="checkbox" bind:checked={m.insecure} /><span>Insecure (http)</span></label>
								{#if canWrite}<button type="button" class="x" aria-label="Remove mirror {m.url}" onclick={() => (mirrors = mirrors.filter((_, j) => j !== i))}>Remove</button>{/if}
							</div>
						{:else}
							<p class="muted small">No items have been added yet.</p>
						{/each}
					</div>
				</fieldset>

				{#if canWrite}
					{#if restarting.length && running}
						<label class="check warn"><input type="checkbox" bind:checked={acceptRestart} /><span>Changing the {restarting.join(' and ')} restarts Docker: {s.apps.length ? `${s.apps.length} app${s.apps.length === 1 ? '' : 's'} stop` : 'apps stop'} for a moment. I understand.</span></label>
					{/if}
					{#if formMessage}<p class="error" role="alert">{formMessage}</p>{/if}
					{#if formDone}<p class="ok-text" role="status">{formDone}</p>{/if}
					{#if formProblem && changed.length}<p class="muted small" role="status">Not ready: {formProblem}</p>{/if}
					<div class="buttons">
						<button type="submit" class="primary" disabled={saving || !!formProblem}>{saving ? 'Saving…' : 'Save'}</button>
						{#if changed.length}<button type="button" onclick={resetForm} disabled={saving}>Discard changes</button>{/if}
					</div>
				{/if}
			</form>
		</section>
	{/if}

	{#if s.catalog}
		<section class="panel block" aria-label="Catalog">
			<div class="sec-head">
				<h2>Catalog</h2>
				{#if canWrite}<button type="button" onclick={syncCatalog} disabled={trainBusy}>Sync catalog</button>{/if}
			</div>
			<p class="muted small">Where apps come from: <span class="mono">{s.catalog.location}</span>. TrueNAS syncs it by itself; the trains below decide which apps are offered.</p>
			<fieldset disabled={!canWrite} class="trains">
				<legend>Preferred trains</legend>
				{#each s.catalog.trains as t (t)}
					<label class="check">
						<input type="checkbox" checked={trains.includes(t)} onchange={(e) => (trains = e.currentTarget.checked ? [...trains, t] : trains.filter((x) => x !== t))} />
						<span>{t}</span>
					</label>
				{/each}
			</fieldset>
			{#if canWrite}
				<div class="buttons">
					<button type="button" class="primary" onclick={saveTrains} disabled={trainBusy || !trainsChanged || trains.length === 0}>Save trains</button>
					{#if trains.length === 0}<span class="muted small">Pick at least one train.</span>{/if}
					{#if trainMessage}<span class="muted small" role="status">{trainMessage}</span>{/if}
				</div>
			{/if}
		</section>
	{/if}

	<section class="panel block" aria-label="Container images">
		<div class="sec-head">
			<h2>Container images</h2>
			{#if canWrite}<button type="button" onclick={() => (dlg = { kind: 'pull' })} disabled={s.status?.state !== 'RUNNING'} title={s.status?.state !== 'RUNNING' ? 'Docker is not running' : undefined}>Pull an image…</button>{/if}
		</div>
		{#if s.images === null}
			<p class="muted small">The images could not be read.</p>
		{:else if s.images.length}
			<div class="scroll">
				<table>
					<thead><tr><th>Image</th><th class="num">Size</th><th>Created</th>{#if canWrite}<th><span class="sr-only">Actions</span></th>{/if}</tr></thead>
					<tbody>
						{#each s.images as i (i.id)}
							<tr>
								<td>
									{#if i.tags.length}{#each i.tags as t (t)}<div class="mono">{t}</div>{/each}{:else}<span class="muted">untagged</span>{/if}
									<span class="muted small mono">{i.id.replace(/^sha256:/, '').slice(0, 12)}</span>
									{#if i.updateAvailable}<span class="badge warn">update available</span>{/if}
									{#if i.dangling}<span class="badge">unused layer</span>{/if}
								</td>
								<td class="num">{i.size !== null ? formatBytes(i.size) : '–'}</td>
								<td>{day(i.created)}</td>
								{#if canWrite}<td class="act"><button type="button" onclick={() => (dlg = { kind: 'delete-image', image: i })} aria-label="Delete {i.tags[0] ?? i.id}">Delete…</button></td>{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else}
			<p class="muted small">No images on this server yet.</p>
		{/if}
	</section>

	{#if s.registries !== null}
		<section class="panel block" aria-label="Registries">
			<div class="sec-head">
				<h2>Registries</h2>
				{#if canWrite}<button type="button" onclick={() => (dlg = { kind: 'registry', registry: null })}>Add a registry…</button>{/if}
			</div>
			<p class="muted small">Logins TrueNAS uses to pull an app's images from a private registry. Passwords are never shown.</p>
			{#if s.registries.length}
				<div class="scroll">
					<table>
						<thead><tr><th>Name</th><th>Address</th><th>Description</th>{#if canWrite}<th><span class="sr-only">Actions</span></th>{/if}</tr></thead>
						<tbody>
							{#each s.registries as r (r.id)}
								<tr>
									<td>{r.name}</td>
									<td class="mono">{r.uri || '–'}</td>
									<td class="muted">{r.description || '–'}</td>
									{#if canWrite}
										<td class="act">
											<button type="button" onclick={() => (dlg = { kind: 'registry', registry: r })} aria-label="Change {r.name}">Change…</button>
											<button type="button" onclick={() => (dlg = { kind: 'delete-registry', registry: r })} aria-label="Delete {r.name}">Delete…</button>
										</td>
									{/if}
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{:else}
				<p class="muted small">No registry logins.</p>
			{/if}
		</section>
	{/if}
{/if}

{#if dlg && s}
	{#key dlg}<AppsDialog what={dlg} data={s} onclose={closed} />{/key}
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
		max-width: 64ch;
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
	.sec-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.6rem;
		flex-wrap: wrap;
	}
	.sec-head h2 {
		margin: 0;
	}
	.btns {
		display: flex;
		gap: 0.4rem;
		flex-wrap: wrap;
	}
	dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.3rem 1.2rem;
		margin: 0.6rem 0 0;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
	}
	.form {
		display: grid;
		gap: 0.9rem;
		margin-top: 0.6rem;
	}
	fieldset {
		border: 0;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.9rem;
		min-width: 0;
	}
	.trains {
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.5rem 0.8rem;
		margin: 0.6rem 0;
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem 1.4rem;
	}
	.trains legend {
		font-size: 0.85rem;
		font-weight: 600;
		padding: 0 0.3rem;
	}
	.group {
		display: grid;
		gap: 0.5rem;
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.7rem 0.8rem;
	}
	.row {
		display: flex;
		gap: 0.6rem;
		align-items: flex-end;
		flex-wrap: wrap;
	}
	.row label {
		flex: 1 1 14rem;
	}
	.row label:has(.size) {
		flex: 0 0 6rem;
	}
	label {
		display: grid;
		gap: 0.3rem;
		font-size: 0.85rem;
		font-weight: 600;
	}
	.check {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
		font-weight: 400;
	}
	.check input {
		margin-top: 0.2rem;
	}
	.warn {
		color: var(--warn, var(--text));
	}
	input[type='text'],
	input[type='number'] {
		font: inherit;
		font-weight: 400;
		color: inherit;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.45rem 0.6rem;
		min-width: 0;
	}
	.buttons {
		display: flex;
		gap: 0.6rem;
		align-items: center;
		flex-wrap: wrap;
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
	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.primary {
		background: var(--accent);
		border-color: var(--accent);
		color: #fff;
	}
	.error {
		color: var(--bad);
	}
	.ok-text {
		color: var(--ok, var(--text));
	}
	.badge {
		font-size: 0.7rem;
		padding: 0.05rem 0.4rem;
		border-radius: 999px;
		border: 1px solid var(--border);
		background: var(--panel-2);
		margin-left: 0.3rem;
	}
	.act {
		text-align: right;
		white-space: nowrap;
	}
	.act button + button {
		margin-left: 0.3rem;
	}
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0 0 0 0);
	}
</style>
