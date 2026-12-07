<script lang="ts">
	import { href } from '#lib/href.ts';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { aclProblems, defaultValues, pruned, validate, type Problem, type Values } from '#lib/app-schema.ts';
	import { needsAcceptance, type CatalogDetails } from '#lib/catalog.ts';
	import SchemaField from '#lib/components/SchemaField.svelte';
	import { plainText } from '#lib/format.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import { postJson } from '#lib/write.ts';

	const live = getLive();
	const train = $derived(page.params.train ?? '');
	const appName = $derived(page.params.name ?? '');

	let details = $state<CatalogDetails | null>(null);
	let loadError = $state<string | null>(null);
	let values = $state<Values>({});
	let name = $state('');

	onMount(async () => {
		try {
			const res = await fetch(`/api/catalog/${encodeURIComponent(train)}/${encodeURIComponent(appName)}`);
			if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? `HTTP ${res.status}`);
			const d = (await res.json()) as CatalogDetails;
			values = defaultValues(d.schema);
			// Suggest the catalog name, or the next free one.
			const taken = new Set(live.apps.map((a) => String(a.name)));
			let suggestion = d.name.replace(/[^a-z0-9-]/g, '-');
			for (let n = 2; taken.has(suggestion); n++) suggestion = `${d.name}-${n}`;
			name = suggestion;
			details = d;
		} catch (err) {
			loadError = (err as Error).message;
		}
	});

	const canWrite = $derived(live.connection.writes.enabled);
	const groups = $derived.by(() => {
		if (!details) return [];
		const order = (details.schema.groups ?? []).map((g) => g.name);
		const byGroup = new Map<string, typeof details.schema.questions>();
		for (const q of details.schema.questions) {
			const g = q.group ?? '';
			byGroup.set(g, [...(byGroup.get(g) ?? []), q]);
		}
		const named = order.filter((g) => byGroup.has(g)).map((g) => ({ name: g, description: details!.schema.groups?.find((x) => x.name === g)?.description ?? '', questions: byGroup.get(g)! }));
		const rest = [...byGroup.entries()].filter(([g]) => !order.includes(g)).map(([g, questions]) => ({ name: g, description: '', questions }));
		return [...named, ...rest];
	});

	interface Review {
		problems: Problem[];
		paths: Array<{ where: string; path: string; dataset: string | null }>;
		risks: string[];
		acceptanceNeeded: boolean;
		secretNames: string[];
		version: string;
	}
	let review = $state<Review | null>(null);
	let reviewing = $state(false);
	let installing = $state(false);
	/** The install's job once TrueNAS has accepted it; its progress and outcome are shown on this page. */
	let jobId = $state<number | null>(null);
	let started = $state(false);
	const job = $derived(jobId == null ? undefined : live.jobs.find((j) => Number(j.id) === jobId));
	const jobState = $derived(String(job?.state ?? ''));
	const jobPercent = $derived.by(() => {
		const p = (job?.progress as { percent?: unknown } | null | undefined)?.percent;
		return typeof p === 'number' ? p : null;
	});
	const jobStep = $derived((job?.progress as { description?: string } | null | undefined)?.description ?? '');
	const working = $derived(started && !['SUCCESS', 'FAILED', 'ABORTED'].includes(jobState));
	let accepted = $state(false);
	let message = $state<string | null>(null);

	const body = () => ({ train, app: appName, name, values: pruned(details!.schema.questions, values), acceptRisks: accepted });

	async function checkIt() {
		if (!details) return;
		message = null;
		review = null;
		accepted = false;
		// The same checks the server makes, first, so simple mistakes show at once.
		const sent = pruned(details.schema.questions, values);
		const local = [...validate(details.schema.questions, sent), ...aclProblems(details.schema.questions, sent)];
		if (local.length) {
			review = { problems: local, paths: [], risks: [], acceptanceNeeded: false, secretNames: [], version: details.version };
			return;
		}
		reviewing = true;
		const result = await postJson<Review>('/api/apps/install/preview', body());
		reviewing = false;
		if (result.ok) review = result.data;
		else message = result.message;
	}

	async function install() {
		if (!details || !review) return;
		installing = true;
		message = null;
		const result = await postJson<{ jobId: number | null }>('/api/apps/install', body());
		installing = false;
		if (result.ok) {
			jobId = result.data.jobId;
			started = true;
		} else message = result.message;
	}

	/** Back to the form after a failed install, with everything still filled in. */
	function again() {
		started = false;
		jobId = null;
		review = null;
		accepted = false;
	}

	// Editing anything after a review makes the review stale.
	$effect(() => {
		JSON.stringify(values);
		name;
		review = null;
		accepted = false;
	});
</script>

<div class="top">
	<h1>{details?.title ?? appName}</h1>
	<a href={href('/apps/install')}>← Catalog</a>
</div>

{#if loadError}
	<p class="panel error" role="alert">Could not read this app from the catalog: {loadError}</p>
{:else if !details}
	<p class="muted">Loading…</p>
{:else}
	<section class="panel intro">
		<div class="head">
			{#if details.icon}<img src={details.icon} alt="" width="48" height="48" referrerpolicy="no-referrer" />{/if}
			<div>
				<p class="muted mono small">{details.name} · {details.train} · {details.humanVersion} (chart {details.version}){details.appVersion ? ` · app ${details.appVersion}` : ''}</p>
				<p>{plainText(details.description)}</p>
				<p class="small">
					{#if details.home}<a href={details.home} target="_blank" rel="noopener noreferrer">Home page ↗</a>{/if}
					{#each details.sources.slice(0, 2) as s (s)} · <a href={s} target="_blank" rel="noopener noreferrer">{new URL(s).hostname} ↗</a>{/each}
				</p>
			</div>
		</div>

		{#if details.risks.length || details.runAs.length || details.capabilities.length}
			<div class="risks" class:warn={needsAcceptance(details)}>
				{#if details.risks.length}<p class="small"><strong>The catalog lists these risks:</strong> {details.risks.join(', ')}.</p>{/if}
				{#each details.runAs as r (r)}<p class="small">{r}</p>{/each}
				{#if details.capabilities.length}
					<details>
						<summary class="small">Extra Linux capabilities ({details.capabilities.length})</summary>
						<ul class="small">
							{#each details.capabilities as c (c.name)}<li><span class="mono">{c.name}</span>: {c.description}</li>{/each}
						</ul>
					</details>
				{/if}
			</div>
		{/if}
		{#if details.unsupported}
			<p class="error small" role="alert">This app can't be installed from Remora: {details.unsupported} Use the TrueNAS UI for it.</p>
		{:else if !details.supported}
			<p class="error small" role="alert">TrueNAS says version {details.version} is not supported on this system.</p>
		{/if}
	</section>

	{#if !details.unsupported}
		<form
			onsubmit={(e) => {
				e.preventDefault();
				void checkIt();
			}}
		>
			<div class="panel field">
				<label for="app-name">Name of the installed app</label>
				<input id="app-name" type="text" bind:value={name} autocomplete="off" spellcheck="false" />
				<p class="muted small">Lowercase letters, digits and hyphens. This is how TrueNAS and Remora list it.</p>
			</div>

			{#each groups as g (g.name)}
				<section class="panel group">
					{#if g.name}<h2>{g.name}</h2>{/if}
					{#if g.description}<p class="muted small">{g.description}</p>{/if}
					{#each g.questions as q (q.variable)}
						<SchemaField question={q} obj={values} />
					{/each}
				</section>
			{/each}

			{#if message}<p class="error" role="alert">{message}</p>{/if}

			{#if started}
				<section class="panel review" role="status" aria-live="polite">
					<h2>Installing {name}</h2>
					{#if jobState === 'SUCCESS'}
						<p class="ok small">{name} is installed. TrueNAS is starting it.</p>
						<div class="buttons"><a href={href(`/apps#app-${name}`)}>Go to the app</a></div>
					{:else if jobState === 'FAILED' || jobState === 'ABORTED'}
						<p class="error small"><strong>The install {jobState === 'ABORTED' ? 'was stopped' : 'failed'}.</strong> Nothing of {name} should be left running; check the Apps page.</p>
						{#if job?.error}<pre class="joberror small">{String(job.error)}</pre>{/if}
						<div class="buttons">
							<a href={href('/apps')}>Apps</a>
							<button type="button" class="primary" onclick={again}>Back to the form</button>
						</div>
					{:else}
						<p class="small">TrueNAS is installing it{jobStep ? ': ' + jobStep : '…'}{jobPercent !== null ? ' (' + jobPercent + '%)' : ''}</p>
						<div class="bar"><span style:width="{jobPercent ?? 0}%"></span></div>
						<p class="muted small">You can leave this page; the job continues and shows in the job tray.</p>
					{/if}
				</section>
			{/if}

			{#if review && !started}
				<section class="panel review" role="status">
					<h2>Review</h2>
					{#if review.problems.length}
						<p class="error small"><strong>Fix these first:</strong></p>
						<ul class="small">
							{#each review.problems as p (p.where + p.message)}<li><strong>{p.where}</strong> {p.message}</li>{/each}
						</ul>
					{:else}
						<p class="small">
							Installs <strong>{name}</strong> from {details.train}/{details.name}, version {review.version}.
						</p>
						{#if review.paths.length}
							<p class="small"><strong>Folders on your pools the app will be given:</strong></p>
							<ul class="small">
								{#each review.paths as p (p.where + p.path)}
									<li><span class="mono">{p.path}</span> (dataset <span class="mono">{p.dataset ?? 'unknown'}</span>) <span class="muted">· {p.where}</span></li>
								{/each}
							</ul>
						{/if}
						{#if review.secretNames.length}<p class="muted small">Passwords and keys you entered ({review.secretNames.join(', ')}) are sent once and never kept or logged by Remora.</p>{/if}
						{#if review.acceptanceNeeded}
							<label class="check small">
								<input type="checkbox" bind:checked={accepted} />
								I understand: {review.risks.map((r) => r.replace(/[.]$/, '')).join('; ')}.
							</label>
						{/if}
						<div class="buttons">
							<button type="button" class="primary" onclick={install} disabled={!canWrite || installing || (review.acceptanceNeeded && !accepted)}>
								{installing ? 'Installing…' : 'Install'}
							</button>
						</div>
						{#if !canWrite}<p class="muted small">Changes are turned off right now, so this can't be installed.</p>{/if}
					{/if}
				</section>
			{/if}

			<div class="buttons" hidden={started}>
				<a href={href('/apps/install')}>Cancel</a>
				<button type="submit" class="primary" disabled={reviewing || !canWrite}>{reviewing ? 'Checking…' : 'Review…'}</button>
			</div>
		</form>
	{/if}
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
	.intro,
	.group,
	.review,
	.field {
		display: grid;
		gap: 0.8rem;
		margin-bottom: 1rem;
	}
	.head {
		display: flex;
		gap: 1rem;
		align-items: flex-start;
	}
	.head img {
		border-radius: 10px;
		background: var(--panel-2);
		object-fit: contain;
	}
	.head p {
		margin: 0 0 0.3rem;
	}
	.risks {
		padding: 0.7rem 0.9rem;
		border-radius: 8px;
		border: 1px solid var(--border);
	}
	.risks.warn {
		border-color: color-mix(in srgb, var(--warn, #d9a400) 60%, transparent);
		background: color-mix(in srgb, var(--warn, #d9a400) 10%, transparent);
	}
	.risks p {
		margin: 0 0 0.3rem;
	}
	h2 {
		margin: 0;
		font-size: 1rem;
	}
	form {
		display: grid;
	}
	#app-name {
		font: inherit;
		color: inherit;
		background: var(--panel);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.4rem 0.6rem;
		max-width: 24rem;
	}
	.check {
		display: flex;
		gap: 0.5rem;
		align-items: flex-start;
	}
	.buttons {
		display: flex;
		gap: 0.6rem;
		justify-content: flex-end;
		align-items: center;
	}
	button {
		font: inherit;
		font-size: 0.9rem;
		padding: 0.4rem 1rem;
		border-radius: 6px;
		border: 1px solid var(--border);
		background: var(--panel-2);
		color: var(--text);
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	button.primary {
		background: var(--accent);
		border-color: var(--accent);
		color: #fff;
	}
	.error {
		color: var(--bad);
		overflow-wrap: anywhere;
	}
	ul {
		margin: 0;
		padding-left: 1.2rem;
	}
	.ok {
		color: var(--ok);
	}
	.joberror {
		margin: 0;
		padding: 0.6rem 0.8rem;
		border-radius: 6px;
		background: var(--panel-2);
		color: var(--bad);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font-family: var(--mono);
	}
	.bar {
		height: 6px;
		border-radius: 3px;
		background: var(--panel-2);
		overflow: hidden;
	}
	.bar span {
		display: block;
		height: 100%;
		background: var(--accent);
		transition: width 0.3s;
	}
</style>
