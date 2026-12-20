<script lang="ts">
	import { href } from '#lib/href.ts';
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { getLive } from '#lib/live.svelte.ts';
	import { isFilesExport } from '#lib/shares-hide.ts';
	import ShareEditor from '#lib/components/ShareEditor.svelte';
	import SmbAclDialog from '#lib/components/SmbAclDialog.svelte';
	import NfsOptionsDialog from '#lib/components/NfsOptionsDialog.svelte';
	import SmbOptionsDialog from '#lib/components/SmbOptionsDialog.svelte';
	import type { NfsShare, SmbShare } from '#lib/live.ts';
	import { getViewer } from '#lib/viewer.ts';
	import { postJson } from '#lib/write.ts';

	const live = getLive();
	const viewer = getViewer();

	/** Controls show only for admins while changes are possible; the server checks again on every change. */
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);

	let editing = $state<{ share: SmbShare | NfsShare | null } | null>(null);
	let aclFor = $state<string | null>(null);
	let aclDone = $state<string | null>(null);
	let optionsFor = $state<string | null>(null);
	let nfsOptionsFor = $state<number | null>(null);
	let toggling = $state<number | null>(null);
	let toggleError = $state<string | null>(null);

	async function toggle(share: SmbShare | NfsShare) {
		const label = kind === 'smb' ? `SMB share '${(share as SmbShare).name}'` : `NFS share ${share.path}`;
		if (share.enabled && !confirm(`Disable ${label}? Clients lose access until it is enabled again.`)) return;
		toggling = Number(share.id);
		toggleError = null;
		const result = await postJson(`/api/shares/${kind}/${share.id}`, { enabled: !share.enabled });
		toggling = null;
		if (!result.ok) toggleError = `${label}: ${result.message}`;
	}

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
	// The read-only exports Remora makes for its Files page can crowd out the real shares: a box to hide them, remembered in this browser.
	const HIDE_KEY = 'remora.shares.hideFilesExports';
	let hideExports = $state(false);
	$effect(() => {
		try {
			hideExports = localStorage.getItem(HIDE_KEY) === '1';
		} catch {
			/* private mode: the box still works for this visit */
		}
	});
	function setHide(on: boolean) {
		hideExports = on;
		try {
			localStorage.setItem(HIDE_KEY, on ? '1' : '0');
		} catch {
			/* ignore */
		}
	}
	const exportCount = $derived(live.nfsShares.filter((s) => isFilesExport(s)).length);
	const nfsAll = $derived(hideExports ? live.nfsShares.filter((s) => !isFilesExport(s)) : live.nfsShares);
	const nfs = $derived(nfsAll.filter((s) => matches(s.path, s.comment, ...(s.aliases ?? []), ...(s.networks ?? []), ...(s.hosts ?? []))));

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
			NFS <span class="count">{nfsAll.length}</span>
		</button>
	</div>
	<input type="search" bind:value={filter} placeholder="Filter by name, path, comment…" aria-label="Filter shares" />
	{#if kind === 'nfs' && exportCount > 0}
		<label class="hide-exports" title="The read-only exports Remora makes for its Files page">
			<input type="checkbox" checked={hideExports} onchange={(e) => setHide(e.currentTarget.checked)} />
			Hide Remora's Files exports <span class="muted small">({exportCount})</span>
		</label>
	{/if}
	{#if canWrite}
		<button type="button" class="new" onclick={() => (editing = { share: null })}>New {kind.toUpperCase()} share</button>
	{/if}
</div>

{#if viewer?.isAdmin && !live.connection.writes.enabled}
	<p class="notice muted">Changes are off: {live.connection.writes.reason}</p>
{/if}
{#if toggleError}<p class="notice error" role="alert">{toggleError}</p>{/if}
{#if aclDone}<p class="notice" role="status">{aclDone}</p>{/if}

<div class="panel table">
	{#if kind === 'smb'}
		<div class="row head smb" role="row">
			<span>Name</span><span>Path</span><span>State</span><span>Access</span><span>Hosts</span><span>Comment</span><span></span>
		</div>
		{#each smb as share (share.id)}
			{@const ds = datasetOf(String(share.path))}
			<div class="row smb" role="row">
				<span class="name">{share.name}{#if !share.browsable}<span class="badge" title="Hidden from network browsing">hidden</span>{/if}</span>
				<span class="mono path" title={share.path}>
					{#if ds}<a href={href(`/datasets?q=${encodeURIComponent(ds)}`)}>{share.path}</a>{:else}{share.path}{/if}
				</span>
				<span class="state">
					{#if canWrite}
						<button
							type="button"
							class="switch-btn"
							role="switch"
							aria-checked={!!share.enabled}
							aria-label="{share.enabled ? 'Disable' : 'Enable'} share"
							disabled={toggling === Number(share.id)}
							onclick={() => toggle(share)}
						><span></span></button>
					{/if}
					<span class="badge {share.enabled ? 'ok' : ''}">{share.enabled ? 'enabled' : 'disabled'}</span>
					{#if share.locked}<span class="badge warn" title="The dataset is encrypted and locked">locked</span>{/if}
				</span>
				<span>{share.readonly ? 'read-only' : 'read/write'}</span>
				<span class="muted small">{hostsAllow(share)}</span>
				<span class="muted small comment">{share.comment || '–'}</span>
				<span class="actions">{#if canWrite}<button type="button" class="link" onclick={() => (editing = { share })}>Edit</button> <button type="button" class="link" onclick={() => ((aclDone = null), (aclFor = String(share.name)))}>Permissions</button> <button type="button" class="link" onclick={() => ((aclDone = null), (optionsFor = String(share.name)))}>Access</button>{/if}</span>
			</div>
		{:else}
			<div class="empty">No SMB shares{q ? ` match “${filter}”` : ''}.</div>
		{/each}
	{:else}
		<div class="row head nfs" role="row">
			<span>Path</span><span>State</span><span>Access</span><span>Clients</span><span>Mapping</span><span>Comment</span><span></span>
		</div>
		{#each nfs as share (share.id)}
			{@const ds = datasetOf(String(share.path))}
			<div class="row nfs" role="row">
				<span class="mono path" title={share.path}>
					{#if ds}<a href={href(`/datasets?q=${encodeURIComponent(ds)}`)}>{share.path}</a>{:else}{share.path}{/if}
					{#if share.aliases?.length}<span class="muted small"> as {share.aliases.join(', ')}</span>{/if}
				</span>
				<span class="state">
					{#if canWrite}
						<button
							type="button"
							class="switch-btn"
							role="switch"
							aria-checked={!!share.enabled}
							aria-label="{share.enabled ? 'Disable' : 'Enable'} share"
							disabled={toggling === Number(share.id)}
							onclick={() => toggle(share)}
						><span></span></button>
					{/if}
					<span class="badge {share.enabled ? 'ok' : ''}">{share.enabled ? 'enabled' : 'disabled'}</span>
					{#if share.locked}<span class="badge warn" title="The dataset is encrypted and locked">locked</span>{/if}
				</span>
				<span>{share.ro ? 'read-only' : 'read/write'}</span>
				<span class="muted small clients" title={nfsClients(share)}>{nfsClients(share)}</span>
				<span class="muted small">{mapping(share)}</span>
				<span class="muted small comment">{share.comment || '–'}</span>
				<span class="actions">{#if canWrite}<button type="button" class="link" onclick={() => (editing = { share })}>Edit</button>{#if !isFilesExport(share)} <button type="button" class="link" onclick={() => ((aclDone = null), (nfsOptionsFor = Number(share.id)))}>Access</button>{/if}{/if}</span>
			</div>
		{:else}
			<div class="empty">No NFS shares{q ? ` match “${filter}”` : hideExports && exportCount ? ' besides the Files exports' : ''}.</div>
		{/each}
	{/if}
</div>

{#if editing}
	<ShareEditor {kind} share={editing.share} onclose={() => (editing = null)} />
{/if}
{#if nfsOptionsFor !== null}
	<NfsOptionsDialog id={nfsOptionsFor} onclose={() => (nfsOptionsFor = null)} ondone={(text) => ((aclDone = text), (nfsOptionsFor = null))} />
{/if}
{#if optionsFor}
	<SmbOptionsDialog share={optionsFor} onclose={() => (optionsFor = null)} ondone={(text) => ((aclDone = text), (optionsFor = null))} />
{/if}
{#if aclFor}
	<SmbAclDialog share={aclFor} onclose={() => (aclFor = null)} ondone={(text) => ((aclDone = text), (aclFor = null))} />
{/if}

<style>
	.hide-exports {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		font-size: 0.85rem;
		white-space: nowrap;
	}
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
		grid-template-columns: minmax(140px, 1.2fr) minmax(200px, 2fr) 170px 90px minmax(120px, 1.2fr) minmax(120px, 1.5fr) 44px;
	}
	.row.nfs {
		grid-template-columns: minmax(220px, 2.2fr) 170px 90px minmax(140px, 1.5fr) minmax(120px, 1fr) minmax(120px, 1.3fr) 44px;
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
	.new {
		margin-left: auto;
		font: inherit;
		padding: 0.4rem 0.9rem;
		border-radius: 6px;
		border: 1px solid var(--accent);
		background: var(--accent);
		color: #fff;
		cursor: pointer;
	}
	.notice {
		margin: -0.4rem 0 0.8rem;
		font-size: 0.85rem;
	}
	.error {
		color: var(--bad);
	}
	.state {
		display: flex;
		gap: 0.4rem;
		align-items: center;
	}
	.switch-btn {
		all: unset;
		box-sizing: border-box;
		cursor: pointer;
		width: 30px;
		height: 17px;
		border-radius: 999px;
		background: var(--border);
		position: relative;
		flex: none;
		transition: background 0.15s;
	}
	.switch-btn span {
		position: absolute;
		top: 2px;
		left: 2px;
		width: 13px;
		height: 13px;
		border-radius: 50%;
		background: #fff;
		transition: transform 0.15s;
	}
	.switch-btn[aria-checked='true'] {
		background: var(--ok);
	}
	.switch-btn[aria-checked='true'] span {
		transform: translateX(13px);
	}
	.switch-btn:disabled {
		opacity: 0.5;
		cursor: progress;
	}
	.switch-btn:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	.actions {
		text-align: right;
	}
	.link {
		all: unset;
		cursor: pointer;
		color: var(--accent);
		font-size: 0.85rem;
	}
	.link:hover {
		text-decoration: underline;
	}
	.link:focus-visible {
		outline: 2px solid var(--accent);
	}
</style>
