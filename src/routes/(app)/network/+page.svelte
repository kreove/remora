<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { formatDateTime, formatRelative } from '#lib/format.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let loading = $state(false);
	const network = $derived(data.network);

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
		<p class="muted small">The server's network ports and addresses, how it finds other machines, and the certificates it holds. Read from the server; nothing here changes anything.</p>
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
		<h2>Interfaces</h2>
		<div class="scroll">
			<table>
				<thead><tr><th>Name</th><th>Kind</th><th>Link</th><th>Addresses</th><th class="num">MTU</th></tr></thead>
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
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>

	{#if network.settings}
		<section class="panel block" aria-label="Names and routes">
			<h2>Names and routes</h2>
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

	<section class="panel block" aria-label="Certificates">
		<h2>Certificates</h2>
		{#if network.certificates.length}
			<div class="scroll">
				<table>
					<thead><tr><th>Name</th><th>Kind</th><th>Name on it</th><th>Key</th><th>Valid until</th><th>Time left</th></tr></thead>
					<tbody>
						{#each network.certificates as c (c.id)}
							<tr>
								<td class="mono">{c.name}</td>
								<td>{CERT_KIND[c.kind]}</td>
								<td>
									{c.commonName ?? '–'}
									{#if c.san.length > 1}<span class="muted small" title={c.san.join(', ')}> +{c.san.length - 1} more</span>{/if}
								</td>
								<td class="muted">{c.key ?? '–'}</td>
								<td>{day(c.validUntil)}</td>
								<td class:bad={c.daysLeft !== null && c.daysLeft <= 7} class:warn={c.daysLeft !== null && c.daysLeft > 7 && c.daysLeft <= 30}>{left(c.daysLeft)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<p class="muted small">Remora pins the certificate TrueNAS shows to browsers and warns on every page 30 days before it ends. The private keys are never read.</p>
		{:else}
			<p class="muted small">TrueNAS listed no certificates.</p>
		{/if}
	</section>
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
