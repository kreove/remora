<script lang="ts">
	/** Chooses the folder of installation images (.iso) on the server, with the same folder browser as an iSCSI file extent. */
	import { formatBytes } from '#lib/format.ts';
	import { parentOf, type BrowseResponse } from '#lib/iscsi.ts';
	import { isoFolderProblem, type IsoList } from '#lib/iso-folder.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		onclose: () => void;
		/** Called after the folder was saved. */
		ondone: (folder: string | null) => void;
	}
	let { onclose, ondone }: Props = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let current = $state<IsoList | null>(null);
	let folder = $state('/mnt');
	let listing = $state<BrowseResponse | null>(null);
	let listError = $state<string | null>(null);
	let busy = $state(false);
	let message = $state<string | null>(null);

	$effect(() => {
		dialog?.showModal();
	});
	$effect(() => {
		void fetch('/api/vms/isos')
			.then((r) => (r.ok ? r.json() : null))
			.then((d: IsoList | null) => {
				current = d;
				if (d?.folder) folder = d.folder;
			})
			.catch(() => {});
	});
	$effect(() => {
		const wanted = folder;
		listError = null;
		void (async () => {
			try {
				const res = await fetch(`/api/iscsi/browse?path=${encodeURIComponent(wanted)}`);
				const body = await res.json().catch(() => null);
				if (wanted !== folder) return;
				if (res.ok) listing = body as BrowseResponse;
				else {
					listing = null;
					listError = (body as { message?: string } | null)?.message ?? `HTTP ${res.status}`;
				}
			} catch (err) {
				if (wanted === folder) listError = (err as Error).message;
			}
		})();
	});
	const crumbs = $derived(folder.split('/').filter(Boolean).map((part, i, all) => ({ part, path: `/${all.slice(0, i + 1).join('/')}` })));
	const problem = $derived(isoFolderProblem(folder));

	async function save(next: string | null): Promise<void> {
		busy = true;
		message = null;
		try {
			await postJson('/api/vms/isos', { folder: next });
			ondone(next);
		} catch (err) {
			message = (err as Error).message;
		} finally {
			busy = false;
		}
	}
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="iso-title">
	<div class="body">
		<h2 id="iso-title">ISO folder</h2>
		<p class="muted small">
			A folder on the server (under /mnt) that holds installation images. The CD-ROM of a virtual machine can then be picked from the .iso files in it and in its folders one level down. Remora only lists the folder; it never changes it.
		</p>
		{#if current && !current.configured}<p class="error" role="alert">This Remora has nowhere to keep the setting (REMORA_SETTINGS_FILE is not set).</p>{/if}
		<p class="small">Now: <span class="mono">{current?.folder ?? 'none chosen'}</span>{#if current?.folder && !current.problem} · {current.isos.length} image{current.isos.length === 1 ? '' : 's'}{/if}</p>
		{#if current?.problem}<p class="error" role="alert">{current.problem}</p>{/if}
		<nav class="crumbs" aria-label="Folder">
			{#each crumbs as c, i (c.path)}
				{#if i > 0}<span class="muted">/</span>{/if}
				<button type="button" class="crumb mono" onclick={() => (folder = c.path)} disabled={c.path === folder}>{i === 0 ? '/' + c.part : c.part}</button>
			{/each}
		</nav>
		<div class="folders" role="listbox" aria-label="Folders in {folder}">
			{#if listError}<p class="muted small">{listError}</p>
			{:else if !listing || listing.path !== folder}<p class="muted small">Reading…</p>
			{:else}
				{#if parentOf(folder)}<button type="button" class="folder" onclick={() => (folder = parentOf(folder)!)}>⬑ up</button>{/if}
				{#each listing.folders as f (f.path)}
					<button type="button" class="folder" onclick={() => (folder = f.path)}>{f.name}{#if f.dataset}<span class="muted small"> dataset</span>{/if}</button>
				{:else}
					<p class="muted small">No folders in here.</p>
				{/each}
				{#if listing.truncated}<p class="muted small">Only the first {listing.folders.length} folders are shown.</p>{/if}
			{/if}
		</div>
		<p class="small">Use: <span class="mono">{folder}</span>{#if problem} <span class="muted">({problem})</span>{/if}</p>
		{#if message}<p class="error" role="alert">{message}</p>{/if}
		<div class="buttons">
			{#if current?.folder}<button type="button" onclick={() => save(null)} disabled={busy}>Stop using {current.folder}</button>{/if}
			<span class="spacer"></span>
			<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
			<button type="button" class="primary" onclick={() => save(folder)} disabled={busy || !!problem || (current !== null && !current.configured)}>{busy ? 'Saving…' : 'Use this folder'}</button>
		</div>
	</div>
</dialog>

<style>
	dialog {
		width: min(620px, calc(100vw - 2rem));
		max-height: calc(100vh - 2rem);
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
		display: grid;
		gap: 0.8rem;
		padding: 1.25rem;
	}
	.crumbs {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.2rem;
	}
	.crumb {
		padding: 0.1rem 0.4rem;
		font-size: 0.85rem;
	}
	.folders {
		display: flex;
		flex-wrap: wrap;
		gap: 0.3rem;
		max-height: 12rem;
		overflow-y: auto;
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.4rem;
	}
	.folder {
		padding: 0.15rem 0.6rem;
		font-size: 0.85rem;
	}
	.buttons {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		flex-wrap: wrap;
	}
	.spacer {
		flex: 1;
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
	.primary {
		background: var(--accent);
		border-color: var(--accent);
		color: #fff;
	}
</style>
