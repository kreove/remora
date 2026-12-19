<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import ShareSettingsDialog from '#lib/components/ShareSettingsDialog.svelte';
	import { formatRelative } from '#lib/format.ts';
	import { href } from '#lib/href.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import { NFS_PROTOCOL_LABEL, SMB_ENCRYPTION_LABEL, SMB_PROTOCOL_LABEL } from '#lib/share-settings.ts';
	import { getViewer } from '#lib/viewer.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const live = getLive();
	const viewer = getViewer();
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);
	const s = $derived(data.settings);
	let dialog = $state<'smb' | 'nfs' | null>(null);
	let note = $state<string | null>(null);
	let loading = $state(false);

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
	const yes = (v: boolean): string => (v ? 'On' : 'Off');
	const where = (list: string[]): string => (list.length ? list.join(', ') : 'Every address');
	const port = (p: number | null): string => (p === null ? 'Chosen by TrueNAS' : String(p));
	const stateText = (state: string | null, enabled: boolean | null): string =>
		state === null ? 'Unknown' : `${state === 'RUNNING' ? 'Running' : state.charAt(0) + state.slice(1).toLowerCase()}${enabled === null ? '' : enabled ? ', starts at boot' : ', does not start at boot'}`;
</script>

<header class="page-head">
	<div>
		<h1>SMB and NFS settings</h1>
		<p class="muted small">
			The settings of the two file-sharing services themselves, not the shares (those are on the <a href={href('/shares')}>Shares</a> page; starting, stopping and the boot setting are on <a href={href('/system')}>System</a>). Admins can change a small, chosen set. Anything that could cut clients off asks first.
		</p>
	</div>
	<div class="actions">
		<span class="muted small">Read {formatRelative(s.readAt)}</span>
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

{#if s.problems.length}<p class="panel error" role="alert">{s.problems.join(' ')}</p>{/if}
{#if note}<p class="panel note ok" role="status">{note}</p>{/if}

{#if s.smb}
	<section class="panel" aria-label="SMB">
		<div class="head">
			<h2>SMB</h2>
			<span class="badge {s.smbService.state === 'RUNNING' ? 'ok' : ''}">{stateText(s.smbService.state, s.smbService.enabled)}</span>
			<span class="spacer"></span>
			{#if canWrite}<button type="button" onclick={() => (dialog = 'smb')} disabled={s.smbAddresses === null}>Change…</button>{/if}
		</div>
		<dl>
			<div><dt>NetBIOS name</dt><dd class="mono">{s.smb.netbiosname}</dd></div>
			<div><dt>Workgroup</dt><dd class="mono">{s.smb.workgroup}</dd></div>
			<div><dt>Description</dt><dd>{s.smb.description || '—'}</dd></div>
			<div><dt>Oldest version allowed</dt><dd>{SMB_PROTOCOL_LABEL[s.smb.minimumProtocol]}</dd></div>
			<div><dt>Encryption</dt><dd>{SMB_ENCRYPTION_LABEL[s.smb.encryption]}</dd></div>
			<div><dt>Multichannel</dt><dd>{yes(s.smb.multichannel)}</dd></div>
			<div><dt>Apple extensions</dt><dd>{yes(s.smb.aapl)}</dd></div>
			<div><dt>Local master browser</dt><dd>{yes(s.smb.localmaster)}</dd></div>
			<div><dt>Listens on</dt><dd class="mono">{where(s.smb.bindip)}</dd></div>
		</dl>
		{#if s.smb.minimumProtocol === 'SMB1'}<p class="note warn small">SMB 1 is allowed. It is old and insecure; use it only for a device that can do nothing newer.</p>{/if}
		{#if s.smb.ntlmv1}<p class="note bad small">NTLMv1 sign-in is switched on. It is very insecure. Remora never changes this; turn it off in TrueNAS unless you have a reason.</p>{/if}
		{#if s.directoryBound}<p class="muted small">Bound to a directory: the NetBIOS name and workgroup come from it and can't be changed here.</p>{/if}
	</section>
{/if}

{#if s.nfs}
	<section class="panel" aria-label="NFS">
		<div class="head">
			<h2>NFS</h2>
			<span class="badge {s.nfsService.state === 'RUNNING' ? 'ok' : ''}">{stateText(s.nfsService.state, s.nfsService.enabled)}</span>
			<span class="spacer"></span>
			{#if canWrite}<button type="button" onclick={() => (dialog = 'nfs')} disabled={s.nfsAddresses === null}>Change…</button>{/if}
		</div>
		<dl>
			<div><dt>Versions offered</dt><dd>{s.nfs.protocols.map((p) => NFS_PROTOCOL_LABEL[p]).join(' and ') || '—'}</dd></div>
			<div><dt>Listens on</dt><dd class="mono">{where(s.nfs.bindip)}</dd></div>
			<div><dt>mountd port</dt><dd class="mono">{port(s.nfs.mountdPort)}</dd></div>
			<div><dt>statd port</dt><dd class="mono">{port(s.nfs.rpcstatdPort)}</dd></div>
			<div><dt>lockd port</dt><dd class="mono">{port(s.nfs.rpclockdPort)}</dd></div>
			<div><dt>Server looks up groups</dt><dd>{yes(s.nfs.userdManageGids)}</dd></div>
			<div><dt>Non-root mounts</dt><dd>{yes(s.nfs.allowNonroot)}</dd></div>
			<div><dt>Kerberos required</dt><dd>{yes(s.nfs.krbRequired)}</dd></div>
		</dl>
		<p class="muted small">Any change restarts the NFS service while it runs: every NFS client pauses until it is back (up to about 90 seconds), Remora's own Files page and your cluster's storage included. Non-root mounts and Kerberos are shown only; change them in TrueNAS.</p>
	</section>
{/if}

{#if dialog === 'smb' && s.smb && s.smbAddresses}
	<ShareSettingsDialog kind="smb" smb={s.smb} addresses={s.smbAddresses} running={s.smbService.state === 'RUNNING'} directoryBound={s.directoryBound !== false} onclose={() => (dialog = null)} ondone={done} />
{:else if dialog === 'nfs' && s.nfs && s.nfsAddresses}
	<ShareSettingsDialog kind="nfs" nfs={s.nfs} addresses={s.nfsAddresses} running={s.nfsService.state === 'RUNNING'} onclose={() => (dialog = null)} ondone={done} />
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
	.mono {
		font-family: var(--mono, monospace);
	}
	.panel + .panel {
		margin-top: 0.8rem;
	}
	.head {
		display: flex;
		align-items: center;
		gap: 0.7rem;
		margin-bottom: 0.6rem;
		flex-wrap: wrap;
	}
	.head h2 {
		margin: 0;
		font-size: 1.05rem;
	}
	.spacer {
		flex: 1;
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
	dl {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
		gap: 0.6rem 1.2rem;
		margin: 0;
	}
	dl div {
		display: grid;
		gap: 0.1rem;
	}
	dt {
		color: var(--muted);
		font-size: 0.8rem;
	}
	dd {
		margin: 0;
		word-break: break-word;
	}
	.note.warn {
		color: var(--warn, #b80);
	}
	.note.bad {
		color: var(--bad);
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
