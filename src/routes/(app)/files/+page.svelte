<script lang="ts">
	import { mountSnippet } from '#lib/files-mounts.ts';
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount, untrack } from 'svelte';
	import ContextMenu, { type MenuItem } from '#lib/components/files/ContextMenu.svelte';
	import FileIcon from '#lib/components/files/FileIcon.svelte';
	import FileList from '#lib/components/files/FileList.svelte';
	import FilePreview from '#lib/components/files/FilePreview.svelte';
	import AclEditor from '#lib/components/files/AclEditor.svelte';
	import PermissionsEditor from '#lib/components/files/PermissionsEditor.svelte';
	import FolderTree from '#lib/components/files/FolderTree.svelte';
	import { describeType, type FileEntry, modeString, parentPath as parentOf, pathParts } from '#lib/files.ts';
	import { FilesModel } from '#lib/files.svelte.ts';
	import { formatBytes, formatDateTime } from '#lib/format.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const live = getLive();
	const model = new FilesModel();
	/** Bumped after an ACL changed, so the permissions section above it reads the item again (an ACL turns its plain mode off). */
	let aclVersion = $state(0);
	let treeVersion = $state(0);
	model.onChanged = () => treeVersion++;

	let menu = $state<{ x: number; y: number; items: MenuItem[] } | null>(null);
	let editingAddress = $state(false);
	let addressText = $state('');
	let addressInput: HTMLInputElement | undefined = $state();
	let picker: HTMLInputElement | undefined = $state();
	let searchBox: HTMLInputElement | undefined = $state();
	let dragDepth = $state(0);
	/** The preview pane (Alt+P), remembered between visits. */
	let showPreview = $state(false);

	const rootLabel = $derived(live.system?.hostname ?? 'This server');
	const crumbs = $derived(
		pathParts(model.path).map((name, i, all) => ({ name, path: `/${all.slice(0, i + 1).join('/')}` }))
	);
	const sel = $derived(model.selectedEntries);
	/** One plain file downloads as itself; folders, shortcuts-free selections of several, as a zip. */
	const asZip = $derived(sel.length > 1 || sel.some((e) => e.kind === 'dir'));
	const canDownload = $derived(sel.length > 0 && sel.every((e) => e.kind === 'file' || e.kind === 'dir'));
	const atRoot = $derived(model.path === '/');
	/** Changes are only offered where the listing says they would be accepted (the writable list, the mount and the file server). */
	const canChange = $derived(!atRoot && !model.busy && model.writable !== false);
	const readOnlyHere = $derived(!atRoot && model.writable === false ? model.readOnlyReason : null);

	onMount(() => {
		// svelte-ignore state_referenced_locally
		void model.go(data.start, false);
		showPreview = localStorage.getItem('remora.files.preview') === '1';
	});

	function togglePreview() {
		showPreview = !showPreview;
		localStorage.setItem('remora.files.preview', showPreview ? '1' : '0');
	}

	// The folder is in the address so a link (or a reload) comes back to it.
	$effect(() => {
		const path = model.path;
		untrack(() => {
			const url = new URL(page.url.href);
			if (path === '/') url.searchParams.delete('path');
			else url.searchParams.set('path', path);
			if (url.href !== page.url.href) replaceState(url, page.state);
		});
	});

	// Folders can change from outside (shares, other people): look again when coming back to the tab.
	function onVisible() {
		if (document.visibilityState === 'visible' && !model.busy) void model.refresh();
	}

	function open(entry: FileEntry) {
		if (entry.kind === 'dir') void model.go(model.pathOf(entry.name));
		else if (entry.kind === 'file') window.open(model.downloadUrl(entry.name, true), '_blank', 'noopener');
	}

	function save(href: string, filename?: string) {
		const a = document.createElement('a');
		a.href = href;
		if (filename) a.download = filename;
		document.body.append(a);
		a.click();
		a.remove();
	}

	function download() {
		if (!canDownload) return;
		if (!asZip) return save(model.downloadUrl(sel[0]!.name), sel[0]!.name);
		if (sel.length > 100) {
			model.error = 'Pick at most 100 items to download together, or download the folder that holds them.';
			return;
		}
		// The browser shows the download as it streams in: the zip is built while it is sent.
		save(model.zipUrl(sel.map((e) => e.name)));
	}

	function downloadFolder() {
		save(model.zipUrl([crumbs.at(-1)!.name], parentOf(model.path)));
	}

	function keepBoth() {
		const d = model.dialog;
		if (d?.kind !== 'conflict') return;
		model.dialog = null;
		d.keepBoth();
	}

	function startRename() {
		if (sel.length === 1) model.renaming = sel[0]!.name;
	}

	function pickFiles(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const files = [...(input.files ?? [])].map((file) => ({ file, dir: model.path }));
		input.value = '';
		if (files.length) model.upload(files);
	}

	function startAddressEdit() {
		addressText = model.path;
		editingAddress = true;
		queueMicrotask(() => addressInput?.select());
	}

	function commitAddress() {
		if (!editingAddress) return;
		editingAddress = false;
		const text = addressText.trim();
		if (text && text !== model.path) void model.go(text.startsWith('/') ? text : `/${text}`);
	}

	/** Drop on a folder (or on the list, meaning the current folder): move or copy items from here, upload files from the desktop. */
	function drop(e: DragEvent, dest: string) {
		e.preventDefault();
		dragDepth = 0;
		const dt = e.dataTransfer;
		if (!dt) return;
		const internal = dt.getData('application/x-remora-files');
		if (internal) {
			if (atRoot && dest === '/') return;
			const paths = JSON.parse(internal) as string[];
			void model.transfer(e.ctrlKey || e.altKey ? 'copy' : 'move', paths, dest);
			return;
		}
		if (dest === '/') {
			model.error = 'Open a pool or folder to put files in. The top level only holds the pools.';
			return;
		}
		// The entries must be read now: they are gone once this event ends.
		const entries = [...dt.items].map((i) => i.webkitGetAsEntry()).filter((x): x is FileSystemEntry => x !== null);
		if (entries.length) void model.uploadTree(entries, dest);
	}

	function context(e: MouseEvent, name: string | null) {
		const hasSel = sel.length > 0 && name !== null;
		const one = sel.length === 1 ? sel[0]! : null;
		const items: MenuItem[] = [];
		if (hasSel) {
			items.push({ label: 'Open', onselect: () => one && open(one), disabled: !one });
			items.push({ label: asZip ? 'Download as zip' : 'Download', onselect: download, disabled: !canDownload });
			items.push({ separator: true, label: '' });
			items.push({ label: 'Cut', hint: 'Ctrl+X', onselect: () => model.copyToClipboard('cut'), disabled: !canChange });
			items.push({ label: 'Copy', hint: 'Ctrl+C', onselect: () => model.copyToClipboard('copy'), disabled: atRoot });
			const dirTarget = one?.kind === 'dir' ? model.pathOf(one.name) : null;
			if (dirTarget) items.push({ label: 'Paste into folder', onselect: () => void model.paste(dirTarget), disabled: !model.clipboard });
			items.push({ separator: true, label: '' });
			items.push({ label: 'Rename', hint: 'F2', onselect: startRename, disabled: !canChange || !one });
			items.push({ label: 'Delete', hint: 'Del', danger: true, onselect: () => model.askDelete(), disabled: !canChange });
			items.push({ separator: true, label: '' });
			items.push({ label: 'Properties', onselect: () => one && model.showProperties(one.name), disabled: !one });
		} else {
			items.push({ label: 'New folder', onselect: () => void model.newFolder(), disabled: !canChange });
			items.push({ label: 'Upload files…', onselect: () => picker?.click(), disabled: !canChange });
			items.push({ label: 'Download this folder as zip', onselect: downloadFolder, disabled: atRoot });
			items.push({ label: 'Paste', hint: 'Ctrl+V', onselect: () => void model.paste(), disabled: !canChange || !model.clipboard });
			items.push({ separator: true, label: '' });
			items.push({ label: 'Refresh', hint: 'F5', onselect: () => void model.refresh() });
		}
		menu = { x: e.clientX, y: e.clientY, items };
	}

	function onkeydown(e: KeyboardEvent) {
		const t = e.target as HTMLElement | null;
		if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
		if (model.dialog || menu) return;
		const ctrl = e.ctrlKey || e.metaKey;
		const k = e.key;
		if (e.altKey && !ctrl && k.toLowerCase() === 'p') {
			togglePreview();
		} else if (k === 'ArrowDown' || k === 'ArrowUp') {
			model.move(k === 'ArrowDown' ? 1 : -1, e.shiftKey);
		} else if (k === 'Home' || k === 'End') {
			model.move(k === 'Home' ? -Infinity : Infinity, e.shiftKey);
		} else if (k === 'Enter') {
			if (sel.length === 1) open(sel[0]!);
		} else if (k === 'Backspace' || (e.altKey && k === 'ArrowUp')) {
			model.up();
		} else if (e.altKey && k === 'ArrowLeft') {
			model.back();
		} else if (e.altKey && k === 'ArrowRight') {
			model.forward();
		} else if (k === 'F2') {
			if (canChange) startRename();
		} else if (k === 'F5' || (ctrl && k.toLowerCase() === 'r')) {
			void model.refresh();
		} else if (k === 'Delete') {
			if (canChange) model.askDelete();
		} else if (ctrl && k.toLowerCase() === 'a') {
			model.selectAll();
		} else if (ctrl && k.toLowerCase() === 'c') {
			model.copyToClipboard('copy');
		} else if (ctrl && k.toLowerCase() === 'x') {
			if (canChange) model.copyToClipboard('cut');
		} else if (ctrl && k.toLowerCase() === 'v') {
			if (canChange) void model.paste();
		} else if (ctrl && k.toLowerCase() === 'f') {
			searchBox?.focus();
		} else if (k === 'Escape') {
			model.clearSelection();
		} else {
			return;
		}
		e.preventDefault();
	}

	// Drives: the pools, with how full they are.
	function poolFor(name: string) {
		return live.pools.find((p) => p.name === name);
	}
	function pct(name: string): number | null {
		const p = poolFor(name);
		const size = Number(p?.size ?? 0);
		return size > 0 ? Math.round((Number(p?.allocated ?? 0) / size) * 100) : null;
	}

	const activeUploads = $derived(model.uploads.filter((u) => u.state === 'queued' || u.state === 'sending'));
	const finishedUploads = $derived(model.uploads.length - activeUploads.length);
</script>

<svelte:window {onkeydown} />
<svelte:document onvisibilitychange={onVisible} />

{#if !data.configured}
	<h1>Files</h1>
	<div class="panel notice">
		{#if data.help}
			<p>The file browser works on NFS mounts in Remora's pod, and the datasets of this server are not mounted there yet (the pod can't mount NFS itself, so they go in the deployment, as the first server's do). Add its pools to the Deployment, with <code>{data.help.root}</code> as their folder, and deploy:</p>
			<pre class="snippet">{mountSnippet(data.help)}</pre>
			<p class="muted small">Then each dataset needs an NFS export for the cluster nodes: the dataset editor has a "Create read-only export" button for that. Use the server's address as the cluster nodes reach it. A pool you never want to change from here can be mounted with <code>readOnly: true</code>; which datasets may change is the writable list in the dataset editor, as for the first server.</p>
		{:else}
			<p>The file browser is not set up. Set <code>REMORA_FILES_ROOT</code> to the folder that holds the mounted datasets (see the README), then restart Remora.</p>
		{/if}
	</div>
{:else}
	<div
		class="explorer"
		role="presentation"
		ondragenter={(e) => e.dataTransfer?.types.includes('Files') && dragDepth++}
		ondragleave={() => dragDepth > 0 && dragDepth--}
		ondrop={() => (dragDepth = 0)}
	>
		<div class="toolbar" role="toolbar" aria-label="File actions">
			<button type="button" onclick={() => void model.newFolder()} disabled={!canChange}>New folder</button>
			<button type="button" onclick={() => picker?.click()} disabled={!canChange}>Upload</button>
			<input bind:this={picker} type="file" multiple hidden onchange={pickFiles} />
			<span class="sep"></span>
			<button type="button" onclick={() => model.copyToClipboard('cut')} disabled={!canChange || !sel.length}>Cut</button>
			<button type="button" onclick={() => model.copyToClipboard('copy')} disabled={atRoot || !sel.length}>Copy</button>
			<button type="button" onclick={() => void model.paste()} disabled={!canChange || !model.clipboard}>Paste</button>
			<span class="sep"></span>
			<button type="button" onclick={startRename} disabled={!canChange || sel.length !== 1}>Rename</button>
			<button type="button" class="danger" onclick={() => model.askDelete()} disabled={!canChange || !sel.length}>Delete</button>
			<span class="sep"></span>
			<button type="button" onclick={download} disabled={!canDownload} title={asZip ? 'Download as a zip' : 'Download'}>{asZip ? 'Download zip' : 'Download'}</button>
			<span class="sep"></span>
			<button type="button" class:on={showPreview} aria-pressed={showPreview} onclick={togglePreview} title="Preview pane (Alt+P)">Preview</button>
		</div>

		<div class="nav">
			<button type="button" class="icon" onclick={() => model.back()} disabled={!model.canBack} aria-label="Back" title="Back (Alt+Left)">←</button>
			<button type="button" class="icon" onclick={() => model.forward()} disabled={!model.canForward} aria-label="Forward" title="Forward (Alt+Right)">→</button>
			<button type="button" class="icon" onclick={() => model.up()} disabled={!model.canUp} aria-label="Up" title="Up (Alt+Up)">↑</button>
			{#if editingAddress}
				<input
					bind:this={addressInput}
					class="address"
					type="text"
					bind:value={addressText}
					spellcheck="false"
					aria-label="Folder path"
					onkeydown={(e) => {
						if (e.key === 'Enter') commitAddress();
						else if (e.key === 'Escape') editingAddress = false;
					}}
					onblur={commitAddress}
				/>
			{:else}
				<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
				<div class="address crumbs" role="navigation" aria-label="Path" onclick={(e) => e.target === e.currentTarget && startAddressEdit()} onkeydown={() => {}}>
					<button type="button" class="crumb" onclick={() => void model.go('/')} ondragover={(e) => e.preventDefault()} ondrop={(e) => drop(e, '/')}>{rootLabel}</button>
					{#each crumbs as c (c.path)}
						<span class="chev">›</span>
						<button type="button" class="crumb" onclick={() => void model.go(c.path)} ondragover={(e) => e.preventDefault()} ondrop={(e) => drop(e, c.path)}>{c.name}</button>
					{/each}
				</div>
			{/if}
			<button type="button" class="icon" onclick={() => void model.refresh()} aria-label="Refresh" title="Refresh (F5)">↻</button>
			<input
				bind:this={searchBox}
				bind:value={model.filter}
				class="search"
				type="search"
				placeholder="Search {atRoot ? rootLabel : crumbs.at(-1)?.name}"
				aria-label="Search this folder"
				onkeydown={(e) => e.key === 'Escape' && ((model.filter = ''), searchBox?.blur())}
			/>
		</div>

		{#if readOnlyHere}
			<div class="readonly" role="status"><strong>Read-only here.</strong> {readOnlyHere}</div>
		{/if}

		{#if model.error}
			<div class="problem" role="alert">
				<span>{model.error}</span>
				<button type="button" onclick={() => (model.error = null)} aria-label="Dismiss">✕</button>
			</div>
		{/if}

		<div class="body" class:withPreview={showPreview}>
			<nav class="pane" aria-label="Folder tree">
				<FolderTree current={model.path} {rootLabel} version={treeVersion} onopen={(p) => void model.go(p)} ondropitems={drop} />
			</nav>
			<section class="main" class:dropping={dragDepth > 0}>
				{#if atRoot && !model.loadError}
					<div class="drives" role="presentation" ondragover={(e) => e.preventDefault()} ondrop={(e) => drop(e, '/')}>
						{#each model.view.filter((e) => e.kind === 'dir' || e.kind === 'link') as e (e.name)}
							{@const used = pct(e.name)}
							<button type="button" class="drive" ondblclick={() => open(e)} onclick={() => void model.go(model.pathOf(e.name))}>
								<FileIcon kind="drive" size={44} />
								<span class="dname">{e.name}</span>
								{#if used !== null}
									<span class="bar"><span style:width="{used}%" class:hot={used >= 90}></span></span>
									<span class="muted small">
										{formatBytes(Number(poolFor(e.name)?.free ?? 0))} free of {formatBytes(Number(poolFor(e.name)?.size ?? 0))}
									</span>
								{:else}
									<span class="muted small">folder</span>
								{/if}
							</button>
						{:else}
							<p class="muted">{model.loading ? 'Loading…' : 'No pools are mounted under the files root.'}</p>
						{/each}
					</div>
				{:else}
					<FileList {model} onopen={open} oncontext={context} ondropitems={drop} />
				{/if}
				{#if dragDepth > 0}<div class="dropmsg">Drop to upload to {atRoot ? 'a folder' : crumbs.at(-1)?.name}</div>{/if}
			</section>
			{#if showPreview}<FilePreview {model} ondownload={download} />{/if}
		</div>

		<div class="status muted" aria-live="polite">
			<span>{model.view.length.toLocaleString()} item{model.view.length === 1 ? '' : 's'}{model.truncated ? ' (more than shown)' : ''}</span>
			{#if sel.length}<span>{sel.length} selected{model.selectedBytes ? `, ${formatBytes(model.selectedBytes)}` : ''}</span>{/if}
			{#if model.clipboard}<span>{model.clipboard.paths.length} on the clipboard ({model.clipboard.mode === 'cut' ? 'cut' : 'copy'})</span>{/if}
			{#if model.busy}<span>Working…</span>{/if}
		</div>
	</div>

	{#if menu}<ContextMenu x={menu.x} y={menu.y} items={menu.items} onclose={() => (menu = null)} />{/if}

	{#if model.uploads.length}
		<div class="tray" role="status" aria-label="Uploads">
			<div class="tray-head">
				<strong>{activeUploads.length ? `Uploading ${activeUploads.length}…` : 'Uploads'}</strong>
				{#if finishedUploads}<button type="button" class="link" onclick={() => model.clearFinishedUploads()}>Clear</button>{/if}
			</div>
			<ul>
				{#each model.uploads.slice(-8) as u (u.id)}
					<li class={u.state}>
						<span class="uname" title="{u.dir}/{u.name}">{u.name}</span>
						{#if u.state === 'sending'}
							<span class="bar"><span style:width="{u.size ? Math.round((u.sent / u.size) * 100) : 100}%"></span></span>
							<button type="button" class="link" onclick={() => model.cancelUpload(u)}>Cancel</button>
						{:else if u.state === 'failed'}
							<span class="bad" title={u.error}>{u.error}</span>
						{:else}
							<span class="muted">{u.state === 'done' ? 'Done' : u.state === 'cancelled' ? (u.error ?? 'Cancelled') : 'Waiting'}</span>
						{/if}
					</li>
				{/each}
			</ul>
		</div>
	{/if}

	{#if model.dialog}
		<div class="backdrop" role="presentation" onmousedown={() => (model.dialog = null)}></div>
		<div class="dialog" class:wide={model.dialog.kind === 'properties'} role="dialog" aria-modal="true" aria-label="Confirm">
			{#if model.dialog.kind === 'delete'}
				<h2>Delete {model.dialog.label}?</h2>
				<p>This deletes for good: there is no recycle bin, and the files can't be brought back{model.dialog.paths.length ? ' (unless a snapshot has them)' : ''}.</p>
				<div class="buttons">
					<button type="button" onclick={() => (model.dialog = null)}>Cancel</button>
					<button type="button" class="danger solid" onclick={() => void model.confirmDelete()}>Delete</button>
				</div>
			{:else if model.dialog.kind === 'conflict'}
				{@const d = model.dialog}
				<h2>{d.message}</h2>
				<ul class="names">
					{#each d.names.slice(0, 6) as n (n)}<li>{n}</li>{/each}
					{#if d.names.length > 6}<li class="muted">and {d.names.length - 6} more</li>{/if}
				</ul>
				<p>Nothing is replaced. Keep both, and the new ones get a number in their name?</p>
				<div class="buttons">
					<button type="button" onclick={() => (model.dialog = null)}>Cancel</button>
					<button type="button" class="primary" onclick={keepBoth}>Keep both</button>
				</div>
			{:else}
				<!-- The folder is read again after a change, so show the fresh entry, not the one from when this opened. -->
				{@const shown = model.dialog}
				{@const e = (shown.kind === 'properties' && model.entries.find((x) => x.name === shown.entry.name)) || model.dialog.entry}
				<h2>{e.name}</h2>
				<dl>
					<dt>Type</dt><dd>{describeType(e)}</dd>
					<dt>Location</dt><dd class="mono">{model.path}</dd>
					{#if e.size !== null}<dt>Size</dt><dd>{formatBytes(e.size)} ({e.size.toLocaleString()} bytes)</dd>{/if}
					<dt>Modified</dt><dd>{formatDateTime(e.modified)}</dd>
					<dt>Permissions</dt><dd class="mono">{modeString(e.mode, e.kind)} ({e.mode === null ? '–' : (e.mode & 0o777).toString(8)})</dd>
					<dt>Owner</dt><dd class="mono">uid {e.uid ?? '–'}, gid {e.gid ?? '–'}</dd>
					{#if e.target !== undefined}<dt>Points to</dt><dd class="mono">{e.target}</dd>{/if}
				</dl>
				{#if (e.kind === 'file' || e.kind === 'dir') && !atRoot}
					{#key `${model.dialog.path}#${aclVersion}`}<PermissionsEditor path={model.dialog.path} isDir={e.kind === 'dir'} onchanged={() => void model.refresh()} />{/key}
					{#key model.dialog.path}<AclEditor path={model.dialog.path} isDir={e.kind === 'dir'} onchanged={() => { aclVersion++; void model.refresh(); }} />{/key}
				{/if}
				<div class="buttons"><button type="button" onclick={() => (model.dialog = null)}>Close</button></div>
			{/if}
		</div>
	{/if}
{/if}

<style>
	.snippet {
		background: var(--panel-2);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.7rem 0.9rem;
		overflow-x: auto;
		font-size: 0.82rem;
		user-select: all;
	}
	.explorer {
		display: flex;
		flex-direction: column;
		height: calc(100vh - 130px);
		min-height: 420px;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--panel);
		overflow: hidden;
	}
	.toolbar,
	.readonly {
		margin: 0 0 0.4rem;
		padding: 0.35rem 0.7rem;
		border: 1px solid var(--border);
		border-radius: 6px;
		background: var(--panel-2);
		font-size: 0.85rem;
		color: var(--muted);
	}
	.readonly strong {
		color: var(--text, inherit);
	}
	.nav {
		display: flex;
		align-items: center;
		gap: 0.35rem;
		padding: 0.4rem 0.6rem;
		border-bottom: 1px solid var(--border);
	}
	button {
		font: inherit;
		font-size: 0.85rem;
		padding: 0.3rem 0.7rem;
		border-radius: 6px;
		border: 1px solid transparent;
		background: none;
		color: var(--text);
		cursor: pointer;
	}
	button:hover:not(:disabled) {
		background: var(--panel-2);
	}
	button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.toolbar .danger {
		color: var(--bad);
	}
	.sep {
		width: 1px;
		align-self: stretch;
		margin: 0.15rem 0.2rem;
		background: var(--border);
	}
	.icon {
		width: 2rem;
		padding: 0.3rem 0;
		text-align: center;
		font-size: 1rem;
	}
	.address {
		flex: 1;
		min-width: 0;
		font: inherit;
		font-size: 0.86rem;
		color: inherit;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.3rem 0.5rem;
	}
	.crumbs {
		display: flex;
		align-items: center;
		overflow: hidden;
		cursor: text;
	}
	.crumb {
		padding: 0.1rem 0.4rem;
		white-space: nowrap;
	}
	.chev {
		color: var(--muted);
	}
	.search {
		width: 220px;
		font: inherit;
		font-size: 0.86rem;
		color: inherit;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.3rem 0.5rem;
	}
	.problem {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
		padding: 0.45rem 0.8rem;
		color: var(--bad);
		background: color-mix(in srgb, var(--bad) 10%, transparent);
		border-bottom: 1px solid var(--border);
		font-size: 0.86rem;
	}
	.problem button {
		padding: 0 0.4rem;
		color: inherit;
	}
	.body {
		display: grid;
		grid-template-columns: 240px 1fr;
		flex: 1;
		min-height: 0;
	}
	.body.withPreview {
		grid-template-columns: 240px minmax(0, 1fr) minmax(280px, 340px);
	}
	.toolbar .on {
		background: var(--accent-soft);
	}
	.pane {
		overflow: auto;
		padding: 0.4rem;
		border-right: 1px solid var(--border);
	}
	.main {
		position: relative;
		min-width: 0;
		min-height: 0;
	}
	.main.dropping {
		outline: 2px dashed var(--accent);
		outline-offset: -4px;
	}
	.dropmsg {
		position: absolute;
		inset: auto 0 1rem 0;
		margin: 0 auto;
		width: max-content;
		padding: 0.4rem 1rem;
		border-radius: 999px;
		background: var(--accent);
		color: #fff;
		font-size: 0.85rem;
		pointer-events: none;
	}
	.drives {
		display: flex;
		flex-wrap: wrap;
		align-content: flex-start;
		gap: 0.75rem;
		padding: 1rem;
		height: 100%;
		overflow: auto;
	}
	.drive {
		display: grid;
		justify-items: start;
		gap: 0.3rem;
		width: 230px;
		padding: 0.7rem;
		text-align: left;
		border-radius: 8px;
	}
	.drive:hover {
		border-color: var(--border);
	}
	.dname {
		font-weight: 600;
	}
	.bar {
		display: block;
		width: 100%;
		height: 8px;
		border-radius: 4px;
		background: var(--panel-2);
		border: 1px solid var(--border);
		overflow: hidden;
	}
	.bar > span {
		display: block;
		height: 100%;
		background: var(--accent);
	}
	.bar > span.hot {
		background: var(--bad);
	}
	.small {
		font-size: 0.78rem;
	}
	.status {
		display: flex;
		gap: 1.5rem;
		padding: 0.3rem 0.8rem;
		border-top: 1px solid var(--border);
		font-size: 0.78rem;
	}
	.notice {
		max-width: 60ch;
	}
	.tray {
		position: fixed;
		right: 1rem;
		bottom: 1rem;
		width: 320px;
		padding: 0.6rem 0.75rem;
		background: var(--panel);
		border: 1px solid var(--border);
		border-radius: 10px;
		box-shadow: 0 10px 30px #0004;
		z-index: 30;
		font-size: 0.82rem;
	}
	.tray-head {
		display: flex;
		justify-content: space-between;
		margin-bottom: 0.3rem;
	}
	.tray ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.3rem;
	}
	.tray li {
		display: grid;
		grid-template-columns: 1fr 90px auto;
		gap: 0.5rem;
		align-items: center;
	}
	.uname {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.bad {
		color: var(--bad);
		grid-column: 2 / -1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.link {
		padding: 0;
		color: var(--accent);
	}
	.backdrop {
		position: fixed;
		inset: 0;
		background: #0007;
		z-index: 40;
	}
	.dialog {
		position: fixed;
		z-index: 41;
		max-height: 88vh;
		overflow: auto;
		top: 8vh;
		left: 50%;
		transform: translateX(-50%);
		width: min(500px, calc(100vw - 2rem));
		padding: 1.25rem;
		background: var(--panel);
		border: 1px solid var(--border);
		border-radius: 10px;
		display: grid;
		gap: 0.8rem;
	}
	.dialog.wide {
		width: min(760px, calc(100vw - 2rem));
	}
	.dialog h2 {
		margin: 0;
		font-size: 1.05rem;
		text-transform: none;
		letter-spacing: 0;
		color: var(--text);
		overflow-wrap: anywhere;
	}
	.dialog p {
		margin: 0;
	}
	.names {
		margin: 0;
		padding-left: 1.2rem;
		overflow-wrap: anywhere;
	}
	dl {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 0.3rem 1rem;
		margin: 0;
		font-size: 0.88rem;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.buttons {
		display: flex;
		justify-content: flex-end;
		gap: 0.5rem;
	}
	.buttons button {
		border-color: var(--border);
		background: var(--panel-2);
	}
	.buttons .primary {
		background: var(--accent);
		border-color: var(--accent);
		color: #fff;
	}
	.buttons .solid {
		background: var(--bad);
		border-color: var(--bad);
		color: #fff;
	}
</style>
