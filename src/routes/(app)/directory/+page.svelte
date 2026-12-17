<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { directoryNotes, TYPE_LABEL } from '#lib/directory.ts';
	import { formatRelative } from '#lib/format.ts';
	import DirectoryDialog from '#lib/components/DirectoryDialog.svelte';
	import { getLive } from '#lib/live.svelte.ts';
	import { getViewer } from '#lib/viewer.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const live = getLive();
	const viewer = getViewer();
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);
	const d = $derived(data.directory);
	const info = $derived(d.info);
	const notes = $derived(directoryNotes(info));
	let dialog = $state<'join' | 'leave' | null>(null);
	let note = $state<string | null>(null);
	let loading = $state(false);
	const joined = $derived(info.type === 'ACTIVEDIRECTORY' && (info.status === 'HEALTHY' || info.status === 'FAULTED'));
	const busyNow = $derived(info.status === 'JOINING' || info.status === 'LEAVING');
	const tone = $derived(info.status === 'HEALTHY' ? 'ok' : info.status === 'FAULTED' ? 'bad' : 'warn');

	async function refresh(): Promise<void> {
		loading = true;
		await invalidateAll();
		loading = false;
	}
	async function done(text: string): Promise<void> {
		dialog = null;
		note = text;
		await refresh();
	}
	// Nothing is bound: the defaults TrueNAS reports (DNS updates, account cache) mean nothing yet.
	const rows = $derived(
		!info.type
			? []
			: [
			['Domain', info.domain],
			['Registered as', info.hostname],
			['Kerberos realm', info.realm],
			['Joined with', info.credentialType === 'KERBEROS_PRINCIPAL' ? 'a Kerberos principal (keytab)' : info.credentialType === 'KERBEROS_USER' ? 'a Kerberos user' : info.credentialType],
			['Site', info.site],
			['Computer account folder', info.computerAccountOu],
			['Updates its DNS records', info.dnsUpdates === null ? null : info.dnsUpdates ? 'yes' : 'no'],
			['Lists directory users and groups', info.accountCache === null ? null : info.accountCache ? 'yes' : 'no']
		].filter((r): r is [string, string] => !!r[1])
	);
</script>

<header class="page-head">
	<div>
		<h1>Directory services</h1>
		<p class="muted small">
			Whether this server is bound to a directory, so that its users and groups can be used for shares and file permissions. Admins can join an Active Directory domain or leave it. FreeIPA and LDAP bindings, ID mapping and trusted domains are changed in TrueNAS.
		</p>
	</div>
	<div class="actions">
		<span class="muted small">Read {formatRelative(d.readAt)}</span>
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

{#if d.problems.length}<p class="panel error" role="alert">{d.problems.join(' ')}</p>{/if}
{#if note}<p class="panel note ok" role="status">{note}</p>{/if}
{#each notes as n (n.text)}<p class="panel note {n.level}" role={n.level === 'bad' ? 'alert' : 'status'}>{n.text}</p>{/each}

<section class="panel" aria-label="Directory service">
	<div class="head">
		<h2>{info.type ? TYPE_LABEL[info.type] : 'Not bound to a directory'}</h2>
		{#if info.status}<span class="badge {tone}">{info.status === 'HEALTHY' ? 'Healthy' : info.status.charAt(0) + info.status.slice(1).toLowerCase()}</span>{/if}
	</div>
	{#if rows.length}
		<dl>
			{#each rows as [k, v] (k)}<dt>{k}</dt><dd>{v}</dd>{/each}
		</dl>
	{:else if !d.problems.length}
		<p class="muted small">This server uses only its own local users and groups.</p>
	{/if}
	{#if canWrite}
		<div class="buttons">
			{#if !info.type && !busyNow}
				<button type="button" onclick={() => ((dialog = 'join'), (note = null))}>Join an Active Directory domain…</button>
			{:else if joined}
				<button type="button" onclick={() => ((dialog = 'leave'), (note = null))}>Leave {info.domain}…</button>
			{/if}
		</div>
	{/if}
</section>

{#if dialog}
	<DirectoryDialog mode={dialog} {info} suggestedHostname={d.suggestedHostname} onclose={() => (dialog = null)} ondone={done} />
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
		max-width: 68ch;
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
	.head {
		display: flex;
		align-items: center;
		gap: 0.7rem;
		margin-bottom: 0.6rem;
	}
	.head h2 {
		margin: 0;
		font-size: 1.05rem;
	}
	.badge {
		padding: 0.1rem 0.55rem;
		border-radius: 999px;
		border: 1px solid var(--border);
		font-size: 0.78rem;
	}
	.badge.ok {
		color: var(--ok, #2a7);
		border-color: currentColor;
	}
	.badge.bad {
		color: var(--bad, #c00);
		border-color: currentColor;
	}
	.badge.warn {
		color: var(--warn, #b80);
		border-color: currentColor;
	}
	dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.3rem 1.2rem;
		margin: 0 0 0.8rem;
		font-size: 0.9rem;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.note.warn {
		border-left: 3px solid var(--warn, #b80);
	}
	.note.bad {
		border-left: 3px solid var(--bad, #c00);
	}
	.error {
		color: var(--bad);
	}
	.buttons {
		display: flex;
		gap: 0.5rem;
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
</style>
