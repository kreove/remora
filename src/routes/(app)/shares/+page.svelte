<script lang="ts">
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { getLive } from '#lib/live.svelte.ts';
	import type { NfsShare, SmbShare } from '#lib/live.ts';

	const live = getLive();

	type Kind = 'smb' | 'nfs';
	let kind = $state<Kind>(page.url.searchParams.get('type') === 'nfs' ? 'nfs' : 'smb');
	let filter = $state(page.url.searchParams.get('q') ?? '');

	function setKind(next: Kind) {
		kind = next;
		const url = new URL(page.url.href);
		url.searchParams.set('type', next);
		replaceState(url, page.state);
	}

	const q = $derived(filter.trim().toLowerCase());
	const matches = (...values: unknown[]) => !q || values.some((v) => String(v ?? '').toLowerCase().includes(q));

	const smb = $derived(live.smbShares.filter((s) => matches(s.name, s.path, s.comment)));
	const nfs = $derived(live.nfsShares.filter((s) => matches(s.path, s.comment, ...(s.aliases ?? []), ...(s.networks ?? []), ...(s.hosts ?? []))));

	/** "/mnt/minivault/backups" -> "minivault/backups", for a link into the dataset table. */
	function datasetOf(path: string): string | null {
		const m = /^\/mnt\/(.+?)\/?$/.exec(path);
		return m ? m[1]! : null;
	}

	function hostsAllow(share: SmbShare): string {
		const options = share.options as { hostsallow?: string[]; hostsdeny?: string[] } | null | undefined;
		const allow = options?.hostsallow ?? [];
		const deny = options?.hostsdeny ?? [];
		if (!allow.length && !deny.length) return 'Any host';
		return [allow.length ? `allow ${allow.join(', ')}` : '', deny.length ? `deny ${deny.join(', ')}` : ''].filter(Boolean).join('; ');
	}

	function nfsClients(share: NfsShare): string {
		const list = [...(share.networks ?? []), ...(share.hosts ?? [])];
		return list.length ? list.join(', ') : 'Everyone';
	}

	/** maproot/mapall as "root → user:group". `maproot_user` can be an object in this API version. */
	function mapping(share: NfsShare): string {
		const name = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' && 'name' in v ? String((v as { name: unknown }).name) : '');
		const all = [name(share.mapall_user), name(share.mapall_group)].filter(Boolean).join(':');
		if (all) return `everyone → ${all}`;
		const root = [name(share.maproot_user), name(share.maproot_group)].filter(Boolean).join(':');
		return root ? `root → ${root}` : '–';
	}
</script>

<div class="top">
	<h1>Shares</h1>
	<div class="switch" role="tablist" aria-label="Share type">
		<button type="button" role="tab" aria-selected={kind === 'smb'} onclick={() => setKind('smb')}>
			SMB <span class="count">{live.smbShares.length}</span>
		</button>
		<button type="button" role="tab" aria-selected={kind === 'nfs'} onclick={() => setKind('nfs')}>
			NFS <span class="count">{live.nfsShares.length}</span>
		</button>
	</div>
	<input type="search" bind:value={filter} placeholder="Filter by name, path, comment…" aria-label="Filter shares" />
</div>

<div class="panel table">
	{#if kind === 'smb'}
		<div class="row head smb" role="row">
			<span>Name</span><span>Path</span><span>State</span><span>Access</span><span>Hosts</span><span>Comment</span>
		</div>
		{#each smb as share (share.id)}
			{@const ds = datasetOf(String(share.path))}
			<div class="row smb" role="row">
				<span class="name">{share.name}{#if !share.browsable}<span class="badge" title="Hidden from network browsing">hidden</span>{/if}</span>
				<span class="mono path" title={share.path}>
					{#if ds}<a href="/datasets?q={encodeURIComponent(ds)}">{share.path}</a>{:else}{share.path}{/if}
				</span>
				<span>
					<span class="badge {share.enabled ? 'ok' : ''}">{share.enabled ? 'enabled' : 'disabled'}</span>
					{#if share.locked}<span class="badge warn" title="The dataset is encrypted and locked">locked</span>{/if}
				</span>
				<span>{share.readonly ? 'read-only' : 'read/write'}</span>
				<span class="muted small">{hostsAllow(share)}</span>
				<span class="muted small comment">{share.comment || '–'}</span>
			</div>
		{:else}
			<div class="empty">No SMB shares{q ? ` match “${filter}”` : ''}.</div>
		{/each}
	{:else}
		<div class="row head nfs" role="row">
			<span>Path</span><span>State</span><span>Access</span><span>Clients</span><span>Mapping</span><span>Comment</span>
		</div>
		{#each nfs as share (share.id)}
			{@const ds = datasetOf(String(share.path))}
			<div class="row nfs" role="row">
				<span class="mono path" title={share.path}>
					{#if ds}<a href="/datasets?q={encodeURIComponent(ds)}">{share.path}</a>{:else}{share.path}{/if}
					{#if share.aliases?.length}<span class="muted small"> as {share.aliases.join(', ')}</span>{/if}
				</span>
				<span>
					<span class="badge {share.enabled ? 'ok' : ''}">{share.enabled ? 'enabled' : 'disabled'}</span>
					{#if share.locked}<span class="badge warn" title="The dataset is encrypted and locked">locked</span>{/if}
				</span>
				<span>{share.ro ? 'read-only' : 'read/write'}</span>
				<span class="muted small clients" title={nfsClients(share)}>{nfsClients(share)}</span>
				<span class="muted small">{mapping(share)}</span>
				<span class="muted small comment">{share.comment || '–'}</span>
			</div>
		{:else}
			<div class="empty">No NFS shares{q ? ` match “${filter}”` : ''}.</div>
		{/each}
	{/if}
</div>

<style>
	.top {
		display: flex;
		align-items: center;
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
	.switch {
		display: inline-flex;
		border: 1px solid var(--border);
		border-radius: 6px;
		overflow: hidden;
	}
	.switch button {
		all: unset;
		cursor: pointer;
		padding: 0.35rem 0.8rem;
		font-weight: 600;
		color: var(--muted);
	}
	.switch button[aria-selected='true'] {
		background: var(--accent-soft);
		color: var(--accent);
	}
	.switch button:focus-visible {
		outline: 2px solid var(--accent);
	}
	.count {
		font-weight: 400;
		margin-left: 0.25rem;
	}
	.table {
		padding: 0;
		overflow-x: auto;
	}
	.row {
		display: grid;
		gap: 0.75rem;
		align-items: center;
		padding: 0.55rem 1rem;
		border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
		min-width: 900px;
	}
	.row:last-child {
		border-bottom: none;
	}
	.row.smb {
		grid-template-columns: minmax(140px, 1.2fr) minmax(200px, 2fr) 150px 90px minmax(120px, 1.2fr) minmax(120px, 1.5fr);
	}
	.row.nfs {
		grid-template-columns: minmax(220px, 2.2fr) 150px 90px minmax(140px, 1.5fr) minmax(120px, 1fr) minmax(120px, 1.3fr);
	}
	.row:not(.head):hover {
		background: var(--panel-2);
	}
	.head {
		font-size: 0.75rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--muted);
		border-bottom: 1px solid var(--border);
	}
	.name {
		font-weight: 600;
		display: flex;
		gap: 0.4rem;
		align-items: baseline;
	}
	.path,
	.clients,
	.comment {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.small {
		font-size: 0.82rem;
	}
</style>
