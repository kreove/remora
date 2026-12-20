<script lang="ts">
	/**
	 * The access options of one NFS share: which account the client's root, or every client, is mapped to, and the security flavours. The server reads the share and the accounts again and checks
	 * everything; handing the files to root and dropping SYS each need a tick.
	 */
	import {
		FLAVOUR_LABEL,
		SECURITY_FLAVOURS,
		dropsSys,
		isRootName,
		mappingProblem,
		sameMapping,
		sortFlavours,
		type MapMode,
		type NfsMapping,
		type SecurityFlavour
	} from '#lib/nfs-share-options.ts';
	import { postJson } from '#lib/write.ts';

	let { id, onclose, ondone }: { id: number; onclose: () => void; ondone: (text: string) => void } = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let path = $state('');
	let filesExport = $state(false);
	let names = $state<{ users: Array<{ name: string; hint: string }>; groups: Array<{ name: string; hint: string }> } | null>(null);
	let mode = $state<MapMode>('none');
	let user = $state('');
	let group = $state('');
	let security = $state<SecurityFlavour[]>([]);
	let original = $state<{ mapping: NfsMapping; security: SecurityFlavour[] }>({ mapping: { mode: 'none', user: null, group: null }, security: [] });
	let acceptRoot = $state(false);
	let acceptSecurityChange = $state(false);
	let busy = $state(false);
	let message = $state<string | null>(null);

	const listId = `nfs-${Math.random().toString(36).slice(2, 8)}`;

	$effect(() => {
		dialog?.showModal();
	});

	async function load(): Promise<void> {
		try {
			const res = await fetch(`/api/shares/nfs-options?id=${id}`);
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				loadError = data.message ?? 'The share could not be read.';
				return;
			}
			path = data.path;
			filesExport = data.filesExport;
			names = data.names;
			mode = data.mapping.mode;
			user = data.mapping.user ?? '';
			group = data.mapping.group ?? '';
			security = data.security;
			original = { mapping: data.mapping, security: data.security };
		} catch {
			loadError = 'The share could not be read.';
		} finally {
			loading = false;
		}
	}
	void load();

	const mapping = $derived<NfsMapping>({ mode, user: mode === 'none' ? null : user.trim() || null, group: mode === 'none' ? null : group.trim() || null });
	const mappingChanged = $derived(!sameMapping(mapping, original.mapping));
	const securityChanged = $derived(sortFlavours(security).join() !== sortFlavours(original.security).join());
	const changed = $derived(!loading && (mappingChanged || securityChanged));
	const toRoot = $derived(mappingChanged && mode !== 'none' && (isRootName(mapping.user, null) || isRootName(mapping.group, null)));
	const losesSys = $derived(securityChanged && dropsSys(original.security, security));

	const why = $derived.by(() => {
		if (loading || loadError || filesExport) return null;
		if (mappingChanged) {
			const p = mappingProblem(mapping);
			if (p) return p;
		}
		if (!changed) return 'Nothing is changed yet.';
		if (toRoot && !acceptRoot) return 'Tick the box that you want to hand the files to root.';
		if (losesSys && !acceptSecurityChange) return 'Tick the box that plain (SYS) clients may be refused.';
		return null;
	});

	function toggle(f: SecurityFlavour): void {
		security = security.includes(f) ? security.filter((x) => x !== f) : [...security, f];
	}

	async function go(): Promise<void> {
		if (why) return;
		busy = true;
		message = null;
		const body: Record<string, unknown> = { id, acceptRoot, acceptSecurityChange };
		if (mappingChanged) body.mapping = { mode, ...(mapping.user ? { user: mapping.user } : {}), ...(mapping.group ? { group: mapping.group } : {}) };
		if (securityChanged) body.security = sortFlavours(security);
		const r = await postJson('/api/shares/nfs-options', body);
		busy = false;
		if (!r.ok) {
			message = r.message;
			return;
		}
		ondone(`The access options of ${path} were changed.`);
	}
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="nfsopt-title">
	<form class="body" onsubmit={(e) => (e.preventDefault(), void go())}>
		<h2 id="nfsopt-title">NFS access: <span class="mono">{path || 'share'}</span></h2>

		{#if loading}
			<p class="muted">Reading the share…</p>
		{:else if loadError}
			<p class="error" role="alert">{loadError}</p>
		{:else if filesExport}
			<p class="warn" role="status">This is one of Remora's own exports for the Files page. Those are read-only for the cluster's nodes and are never mapped, so there is nothing to change here.</p>
		{:else}
			<fieldset>
				<legend>Which account the files are handed to</legend>
				<label class="check"><input type="radio" name="nfsmode" value="none" bind:group={mode} /> <span><strong>No mapping</strong> <span class="muted small block">Each client's own user ids are used. The client's root is made into a harmless account (root squash).</span></span></label>
				<label class="check"><input type="radio" name="nfsmode" value="root" bind:group={mode} /> <span><strong>Map the client's root to…</strong> <span class="muted small block">Only root on the client is mapped; everyone else keeps their own ids.</span></span></label>
				<label class="check"><input type="radio" name="nfsmode" value="all" bind:group={mode} /> <span><strong>Map every client user to…</strong> <span class="muted small block">Whoever connects, the files are used as this account.</span></span></label>
				{#if mode !== 'none'}
					<div class="pair">
						<label><span>User</span><input type="text" bind:value={user} list="{listId}-users" autocomplete="off" spellcheck="false" placeholder="User name" required /></label>
						<label><span>Group <span class="muted">(optional)</span></span><input type="text" bind:value={group} list="{listId}-groups" autocomplete="off" spellcheck="false" placeholder="Group name" /></label>
					</div>
					{#if names}
						<datalist id="{listId}-users">{#each names.users as u (u.name)}<option value={u.name} label={u.hint}></option>{/each}</datalist>
						<datalist id="{listId}-groups">{#each names.groups as g (g.name)}<option value={g.name} label={g.hint}></option>{/each}</datalist>
					{/if}
				{/if}
				{#if toRoot}
					<p class="warn small" role="status">This hands the files to root: {mode === 'all' ? 'every client it covers' : "each client's root"} would act as root on them.</p>
					<label class="check"><input type="checkbox" bind:checked={acceptRoot} /> <span>I want clients to act as root on this share.</span></label>
				{/if}
			</fieldset>

			<fieldset>
				<legend>Security</legend>
				<p class="muted small">None ticked is TrueNAS's default (SYS). The Kerberos flavours only work when Kerberos is set up on the server and the clients: TrueNAS accepts them here either way, and clients that can't use them are then refused.</p>
				{#each SECURITY_FLAVOURS as f (f)}
					<label class="check"><input type="checkbox" checked={security.includes(f)} onchange={() => toggle(f)} /> <span>{FLAVOUR_LABEL[f]}</span></label>
				{/each}
				{#if losesSys}
					<p class="warn small" role="status">Without SYS, clients that connect the plain way (most Linux mounts) are refused.</p>
					<label class="check"><input type="checkbox" bind:checked={acceptSecurityChange} /> <span>I know plain clients may be refused.</span></label>
				{/if}
			</fieldset>
			<p class="muted small">The export is updated without restarting NFS; clients that have it mounted pick the change up as they go.</p>
		{/if}

		{#if why && changed}<p class="error small" role="alert">{why}</p>{/if}
		{#if message}<p class="error" role="alert">{message}</p>{/if}
		<div class="buttons">
			<span class="muted small">{loading || loadError || filesExport ? '' : changed ? 'Changed, not saved yet' : 'Nothing is changed yet.'}</span>
			<span class="spacer"></span>
			<button type="button" onclick={() => dialog?.close()} disabled={busy}>{filesExport ? 'Close' : 'Cancel'}</button>
			{#if !filesExport}<button type="submit" class="primary" disabled={busy || loading || !!loadError || !!why}>{busy ? 'Working…' : 'Save'}</button>{/if}
		</div>
	</form>
</dialog>

<style>
	dialog {
		width: min(600px, calc(100vw - 2rem));
		max-height: calc(100vh - 2rem);
		overflow-x: hidden;
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--panel);
		color: var(--text);
	}
	dialog::backdrop {
		background: #0007;
	}
	.body {
		min-width: 0;
		display: grid;
		gap: 0.8rem;
		padding: 1.25rem;
	}
	h2 {
		margin: 0;
	}
	h2 .mono {
		text-transform: none;
	}
	fieldset {
		display: grid;
		gap: 0.6rem;
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 0.8rem;
		margin: 0;
		min-width: 0;
	}
	.pair {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.6rem;
	}
	.pair label {
		display: grid;
		gap: 0.25rem;
		min-width: 0;
	}
	input[type='text'] {
		width: 100%;
		box-sizing: border-box;
		min-width: 0;
	}
	label.check {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
	}
	.block {
		display: block;
	}
	.buttons {
		display: flex;
		gap: 0.5rem;
		align-items: center;
	}
	.spacer {
		flex: 1;
	}
	.small {
		font-size: 0.8rem;
		margin: 0;
	}
	.mono {
		font-family: var(--mono, monospace);
		overflow-wrap: anywhere;
	}
	.warn {
		color: var(--warn, #b80);
		margin: 0;
	}
	.error {
		color: var(--bad);
		margin: 0;
	}
	button {
		font: inherit;
		padding: 0.45rem 0.9rem;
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
	@media (max-width: 560px) {
		.pair {
			grid-template-columns: 1fr;
		}
	}
</style>
