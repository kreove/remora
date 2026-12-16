<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { useProblem, type CertChoices } from '#lib/cert-switch.ts';
	import CertificateDialog from '#lib/components/CertificateDialog.svelte';
	import InterfaceDialog, { type Mode } from '#lib/components/InterfaceDialog.svelte';
	import NetSettingsDialog from '#lib/components/NetSettingsDialog.svelte';
	import RouteDialog from '#lib/components/RouteDialog.svelte';
	import { formatDateTime, formatRelative } from '#lib/format.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import { getViewer } from '#lib/viewer.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let loading = $state(false);
	const network = $derived(data.network);

	const live = getLive();
	const viewer = getViewer();
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);

	// What the certificate dialogs need (admins only): the DNS authenticators, the ACME services, and this server's host.
	let choices = $state<CertChoices | null>(null);
	let choicesProblem = $state<string | null>(null);
	let cert = $state<{ use: import('#lib/network.ts').CertificateRow | null } | null>(null);

	$effect(() => {
		if (!canWrite || choices || choicesProblem) return;
		void fetch('/api/certificates')
			.then(async (r) => {
				const body = await r.json().catch(() => null);
				if (!r.ok) throw new Error(body?.message ?? `HTTP ${r.status}`);
				choices = (body as { choices: CertChoices }).choices;
			})
			.catch((err: Error) => (choicesProblem = err.message));
	});

	// What the interface dialog needs (admins only): the address Remora uses for this server and whether staged changes are waiting.
	let netInfo = $state<{ host: string; canSetHost: boolean; pending: boolean | null } | null>(null);
	let ifaceEdit = $state<Mode | null>(null);

	$effect(() => {
		if (!canWrite || netInfo) return;
		void fetch('/api/network')
			.then(async (r) => {
				const body = await r.json().catch(() => null);
				if (r.ok) netInfo = body as typeof netInfo;
			})
			.catch(() => {});
	});

	let editSettings = $state(false);
	let routeEdit = $state<{ route: import('#lib/network.ts').StaticRoute | null; removing: boolean } | null>(null);

	async function netClosed(changed: boolean): Promise<void> {
		editSettings = false;
		routeEdit = null;
		ifaceEdit = null;
		if (changed) {
			netInfo = null;
			await refresh();
		}
	}

	const now = $derived(network?.readAt ?? 0);
	const inUse = $derived(network?.certificates.find((c) => c.usedByUi)?.name ?? null);

	async function closed(changed: boolean): Promise<void> {
		cert = null;
		if (changed) {
			choices = null;
			choicesProblem = null;
			await refresh();
		}
	}

	async function refresh(): Promise<void> {
		loading = true;
		try {
			await invalidateAll();
		} finally {
			loading = false;
		}
	}

	const day = (at: number | null) => (at === null ? '–' : new Date(at).toISOString().slice(0, 10));
	const KIND: Record<string, string> = { physical: 'Port', vlan: 'VLAN', bridge: 'Bridge', lag: 'Link aggregation', other: 'Other' };
	const CERT_KIND: Record<string, string> = { certificate: 'Certificate', ca: 'Authority', csr: 'Signing request' };
	const left = (days: number | null) => (days === null ? '–' : days < 0 ? `ended ${-days} day${days === -1 ? '' : 's'} ago` : days === 0 ? 'ends today' : days === 1 ? '1 day' : days < 90 ? `${days} days` : days < 730 ? `${Math.round(days / 30)} months` : `${(days / 365).toFixed(1)} years`);
</script>

<header class="page-head">
	<div>
		<h1>Network</h1>
		<p class="muted small">The server's network ports and addresses, how it finds other machines, and the certificates it holds. Read from the server; admins can get a Let's Encrypt certificate and use it for the web interface.</p>
	</div>
	<div class="actions">
		{#if network}<span class="muted small" title={formatDateTime(network.readAt)}>Read {formatRelative(network.readAt)}</span>{/if}
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

{#if data.problem}
	<p class="panel error" role="alert">Could not read the network: {data.problem}</p>
{/if}

{#if network}
	{#each network.problems as p (p)}<p class="panel error" role="alert">{p}</p>{/each}

	{#if network.notes.length}
		<ul class="panel notes" aria-label="Worth a look">
			{#each network.notes as n (n.text)}<li class={n.tone}>{n.text}</li>{/each}
		</ul>
	{/if}

	<section class="panel block" aria-label="Interfaces">
		<div class="sec-head">
			<h2>Interfaces</h2>
			{#if canWrite && netInfo}
				<span class="btns">
					<button type="button" onclick={() => (ifaceEdit = { mode: 'create', kind: 'vlan' })}>New VLAN…</button>
					<button type="button" onclick={() => (ifaceEdit = { mode: 'create', kind: 'bridge' })}>New bridge…</button>
					<button type="button" onclick={() => (ifaceEdit = { mode: 'create', kind: 'lag' })}>New bond…</button>
				</span>
			{/if}
		</div>
		{#if canWrite && netInfo?.pending}<p class="panel error" role="alert">TrueNAS holds network changes that were staged but not applied (in TrueNAS or another tool). Remora will not change interfaces until they are applied or discarded there.</p>{/if}
		<div class="scroll">
			<table>
				<thead><tr><th>Name</th><th>Kind</th><th>Link</th><th>Addresses</th><th class="num">MTU</th>{#if canWrite && netInfo && !netInfo.pending}<th><span class="sr-only">Actions</span></th>{/if}</tr></thead>
				<tbody>
					{#each network.interfaces as i (i.name)}
						<tr class:idle={!i.up && !i.addresses.length}>
							<td>
								<span class="mono">{i.name}</span>
								{#if i.description}<span class="muted small"> {i.description}</span>{/if}
							</td>
							<td>
								{KIND[i.kind]}
								{#if i.kind === 'vlan' && i.parent}<span class="muted small"> {i.vlan} on <span class="mono">{i.parent}</span></span>{/if}
								{#if i.members.length}<span class="muted small"> of <span class="mono">{i.members.join(', ')}</span></span>{/if}
							</td>
							<td>
								<span class="badge {i.up ? 'ok' : i.addresses.length ? 'bad' : ''}">{i.up ? 'up' : 'down'}</span>
								{#if i.media}<span class="muted small"> {i.media}</span>{/if}
							</td>
							<td class="mono">{#if i.addresses.length}{i.addresses.join(', ')}{:else if i.dhcp}<span class="muted">from DHCP</span>{:else}<span class="muted">–</span>{/if}</td>
							<td class="num">{i.mtu ?? '–'}</td>
							{#if canWrite && netInfo && !netInfo.pending}
								<td class="act">
									{#if i.kind !== 'other'}
										<button type="button" onclick={() => (ifaceEdit = { mode: 'update', iface: i })} aria-label="Change {i.name}">Change…</button>
									{/if}
									{#if i.kind === 'vlan' || i.kind === 'bridge' || i.kind === 'lag'}
										<button type="button" onclick={() => (ifaceEdit = { mode: 'delete', iface: i })} aria-label="Delete {i.name}">Delete…</button>
									{/if}
								</td>
							{/if}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>

	{#if network.settings}
		<section class="panel block" aria-label="Names and routes">
			<div class="sec-head">
				<h2>Names and routes</h2>
				{#if canWrite}<button type="button" onclick={() => (editSettings = true)}>Change…</button>{/if}
			</div>
			<dl>
				<dt>Host name</dt>
				<dd class="mono">{network.settings.hostname ?? '–'}{network.settings.domain ? `.${network.settings.domain}` : ''}</dd>
				<dt>Default gateway</dt>
				<dd class="mono">{[network.settings.gateway4, network.settings.gateway6].filter(Boolean).join(', ') || '–'}</dd>
				<dt>Name servers</dt>
				<dd class="mono">{network.settings.nameservers.join(', ') || '–'}</dd>
				<dt>Search domains</dt>
				<dd class="mono">{network.settings.searchDomains.join(', ') || '–'}</dd>
			</dl>
		</section>
	{/if}

	{#if network.routes}
		<section class="panel block" aria-label="Static routes">
			<div class="sec-head">
				<h2>Static routes</h2>
				{#if canWrite}<button type="button" onclick={() => (routeEdit = { route: null, removing: false })}>New route…</button>{/if}
			</div>
			{#if network.routes.length}
				<div class="scroll">
					<table>
						<thead><tr><th>Destination</th><th>Gateway</th><th>Note</th>{#if canWrite}<th><span class="sr-only">Actions</span></th>{/if}</tr></thead>
						<tbody>
							{#each network.routes as r (r.id)}
								<tr>
									<td class="mono">{r.destination}</td>
									<td class="mono">{r.gateway}</td>
									<td class="muted">{r.description || '–'}</td>
									{#if canWrite}
										<td class="act">
											<button type="button" onclick={() => (routeEdit = { route: r, removing: false })} aria-label="Change the route to {r.destination}">Change…</button>
											<button type="button" onclick={() => (routeEdit = { route: r, removing: true })} aria-label="Delete the route to {r.destination}">Delete…</button>
										</td>
									{/if}
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{:else}
				<p class="muted small">No static routes: everything outside the server's own networks goes through the default gateway.</p>
			{/if}
		</section>
	{/if}

	<section class="panel block" aria-label="Certificates">
		<div class="sec-head">
			<h2>Certificates</h2>
			{#if canWrite && choices}<button type="button" onclick={() => (cert = { use: null })}>Get a certificate…</button>{/if}
		</div>
		{#if canWrite && choicesProblem}<p class="muted small">Certificate changes are not available: {choicesProblem}</p>{/if}
		{#if network.certificates.length}
			<div class="scroll">
				<table>
					<thead><tr><th>Name</th><th>Kind</th><th>Name on it</th><th>Key</th><th>Valid until</th><th>Time left</th>{#if canWrite && choices}<th><span class="sr-only">Actions</span></th>{/if}</tr></thead>
					<tbody>
						{#each network.certificates as c (c.id)}
							<tr>
								<td>
									<span class="mono">{c.name}</span>
									{#if c.usedByUi}<span class="badge" title="The certificate this server's web interface presents">web interface</span>{/if}
									{#if c.acmeUri && c.renewDays}<span class="muted small" title="TrueNAS asks the ACME service for a new one by itself this many days before it ends"> renews itself {c.renewDays} days before the end</span>{/if}
								</td>
								<td>{CERT_KIND[c.kind]}</td>
								<td>
									{c.commonName ?? '–'}
									{#if c.san.length > 1}<span class="muted small" title={c.san.join(', ')}> +{c.san.length - 1} more</span>{/if}
								</td>
								<td class="muted">{c.key ?? '–'}</td>
								<td>{day(c.validUntil)}</td>
								<td class:bad={c.daysLeft !== null && c.daysLeft <= 7} class:warn={c.daysLeft !== null && c.daysLeft > 7 && c.daysLeft <= 30}>{left(c.daysLeft)}</td>
								{#if canWrite && choices}
									<td class="act">
										{#if c.kind === 'certificate' && !c.usedByUi}
											{@const why = useProblem(c, choices.host, now) ?? (choices.canSwitch ? null : choices.cannotSwitchWhy)}
											<button type="button" onclick={() => (cert = { use: c })} disabled={why !== null} title={why ?? undefined} aria-label="Use {c.name} for the web interface">Use for the web interface…</button>
										{/if}
									</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<p class="muted small">Remora warns on every page 30 days before a certificate ends. TrueNAS 27 cannot make a self-signed certificate, so a new one comes from Let's Encrypt (renewed by TrueNAS itself afterwards). The private keys are never read.</p>
		{:else}
			<p class="muted small">TrueNAS listed no certificates.</p>
		{/if}
	</section>
{/if}

{#if editSettings && network?.settings}
	<NetSettingsDialog settings={network.settings} interfaces={network.interfaces} onclose={netClosed} />
{/if}
{#if ifaceEdit && network && netInfo}
	{#key ifaceEdit}<InterfaceDialog what={ifaceEdit} interfaces={network.interfaces} host={netInfo.host} canSetHost={netInfo.canSetHost} onclose={netClosed} />{/key}
{/if}
{#if routeEdit}
	{#key routeEdit}<RouteDialog route={routeEdit.route} removing={routeEdit.removing} onclose={netClosed} />{/key}
{/if}

{#if cert && choices}
	{#key cert}<CertificateDialog use={cert.use} {choices} taken={network?.certificates.map((c) => c.name) ?? []} current={inUse} onclose={closed} />{/key}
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
		max-width: 60ch;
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
	.act button + button {
		margin-left: 0.3rem;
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
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0 0 0 0);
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
	.error {
		color: var(--bad);
	}
	.notes {
		list-style: none;
		margin: 0 0 1rem;
		padding: 0.7rem 1rem;
		display: grid;
		gap: 0.3rem;
	}
	.notes .bad {
		color: var(--bad);
	}
	.notes .warn {
		color: var(--warn);
	}
	.block {
		margin-bottom: 1.1rem;
		display: grid;
		gap: 0.7rem;
	}
	.block h2,
	.block p {
		margin: 0;
	}
	.scroll {
		overflow-x: auto;
	}
	table {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.88rem;
	}
	th {
		text-align: left;
		font-weight: 600;
		color: var(--muted);
		font-size: 0.75rem;
		padding: 0.3rem 0.5rem;
		border-bottom: 1px solid var(--border);
		white-space: nowrap;
	}
	th.num,
	td.num {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	td {
		padding: 0.4rem 0.5rem;
		border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
	}
	tr.idle {
		opacity: 0.6;
	}
	td.bad {
		color: var(--bad);
		font-weight: 600;
	}
	td.warn {
		color: var(--warn);
		font-weight: 600;
	}
	dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.3rem 1.2rem;
		margin: 0;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
		min-width: 0;
		overflow-wrap: anywhere;
	}
</style>
