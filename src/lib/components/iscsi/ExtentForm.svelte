<script lang="ts">
	import { untrack } from 'svelte';
	import { BLOCK_SIZES, extentNameProblem, extentPathProblem, MAX_COMMENT, parentOf, textProblem, type BrowseResponse, type ExtentType, type IscsiChoices, type IscsiExtent, type IscsiResponse } from '#lib/iscsi.ts';
	import { postJson } from '#lib/write.ts';
	import Frame from './Frame.svelte';

	interface Props {
		iscsi: IscsiResponse;
		choices: IscsiChoices | null;
		/** Null: a new extent. */
		extent: IscsiExtent | null;
		onclose: () => void;
		ondone: (message: string) => void;
	}
	let { iscsi, choices, extent, onclose, ondone }: Props = $props();

	const start = untrack(() => extent);
	let name = $state(start?.name ?? '');
	let type = $state<ExtentType>('DISK');
	let disk = $state('');
	// the file extent's place: a folder picked in the browser below plus a file name (the name defaults to <extent name>.img)
	let folder = $state('/mnt');
	let fileName = $state('');
	let listing = $state<BrowseResponse | null>(null);
	let listError = $state<string | null>(null);
	const path = $derived(`${folder}/${fileName.trim() || (name ? `${name}.img` : '')}`);
	let sizeGiB = $state(10);
	let blocksize = $state<number>(512);
	let ro = $state(start?.ro ?? false);
	let enabled = $state(start?.enabled ?? true);
	let comment = $state(start?.comment ?? '');
	let accept = $state(false);
	let busy = $state(false);
	let error = $state<string | null>(null);

	const free = $derived(Object.keys(choices?.disks ?? {}).filter((d) => !iscsi.extents.some((e) => e.type === 'DISK' && e.backing === d)).sort());
	const cutsOff = $derived(!!start && start.usedBy.length > 0 && (ro !== start.ro || (!enabled && start.enabled)));
	const connected = $derived(start ? iscsi.targets.filter((t) => start.usedBy.some((u) => u.target === t.id)).reduce((n, t) => n + t.sessions, 0) : 0);
	const bytes = $derived(Math.round(sizeGiB * 2 ** 30));
	const problem = $derived(
		extentNameProblem(name) ??
			textProblem(comment, MAX_COMMENT) ??
			(start
				? cutsOff && connected && !accept
					? 'Tick the box to accept disconnecting the connected clients.'
					: null
				: type === 'DISK'
					? disk
						? null
						: choices
							? free.length
								? 'Pick a zvol.'
								: 'TrueNAS offers no free zvol. Make one with New volume on the Datasets page first.'
							: 'Reading the zvols…'
					: (extentPathProblem(path) ?? (!(sizeGiB >= 1) ? 'The file must be at least 1 GiB.' : bytes % blocksize !== 0 ? 'The size must be a multiple of the block size.' : null)))
	);

	// list the folder whenever it changes (only while a new file extent is being made)
	$effect(() => {
		if (start || type !== 'FILE') return;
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

	async function save(): Promise<void> {
		if (problem) return;
		busy = true;
		error = null;
		const body = start
			? { action: 'extent-update', id: start.id, ...(name !== start.name ? { name } : {}), ...(comment !== start.comment ? { comment } : {}), ...(enabled !== start.enabled ? { enabled } : {}), ...(ro !== start.ro ? { ro } : {}), acceptDisconnect: accept }
			: { action: 'extent-create', name, type, ...(type === 'DISK' ? { disk } : { path, filesize: bytes }), blocksize, ro, enabled, comment };
		const r = await postJson('/api/iscsi', body);
		busy = false;
		if (r.ok) ondone(start ? `Extent ${name} saved.` : `Extent ${name} created. Add it to a target as a LUN to use it.`);
		else error = r.message;
	}
</script>

<Frame title={start ? `Change extent ${start.name}` : 'New extent'} submit={start ? 'Save' : 'Create extent'} {busy} {error} {problem} onsubmit={save} {onclose}>
	<label class="field">
		<span class="muted small">Name</span>
		<input bind:value={name} class="mono" spellcheck="false" autocomplete="off" aria-label="Extent name" />
		{#if name && extentNameProblem(name)}<span class="hint bad">{extentNameProblem(name)}</span>{/if}
	</label>

	{#if !start}
		<fieldset>
			<legend class="muted small">What holds the data</legend>
			<div class="row">
				<label class="check"><input type="radio" bind:group={type} value="DISK" /> A zvol</label>
				<label class="check"><input type="radio" bind:group={type} value="FILE" /> A new file</label>
			</div>
			{#if type === 'DISK'}
				<label class="field">
					<span class="muted small">Zvol</span>
					<select bind:value={disk} aria-label="Zvol">
						<option value="">Pick one…</option>
						{#each free as d (d)}<option value={d}>{d}</option>{/each}
					</select>
				</label>
				<p class="hint">The extent uses a zvol that exists already (make one with New volume on the Datasets page) and that is not an extent yet. Removing the extent never removes the zvol.</p>
			{:else}
				<div class="field">
					<span class="muted small">Folder</span>
					<nav class="crumbs" aria-label="Folder">
						{#each crumbs as c, i (c.path)}
							{#if i > 0}<span class="muted">/</span>{/if}
							<button type="button" class="crumb mono" onclick={() => (folder = c.path)} disabled={c.path === folder}>{i === 0 ? '/' + c.part : c.part}</button>
						{/each}
					</nav>
					<div class="folders" role="listbox" aria-label="Folders in {folder}">
						{#if listError}<p class="hint bad">{listError}</p>
						{:else if !listing || listing.path !== folder}<p class="hint">Reading…</p>
						{:else}
							{#if parentOf(folder)}<button type="button" class="folder" onclick={() => (folder = parentOf(folder)!)}>⬑ up</button>{/if}
							{#each listing.folders as f (f.path)}
								<button type="button" class="folder" onclick={() => (folder = f.path)}>{f.name}{#if f.dataset}<span class="muted small"> dataset</span>{/if}</button>
							{:else}
								<p class="hint">No folders in here.</p>
							{/each}
							{#if listing.truncated}<p class="hint">Only the first {listing.folders.length} folders are shown.</p>{/if}
						{/if}
					</div>
				</div>
				<label class="field">
					<span class="muted small">File name</span>
					<input bind:value={fileName} placeholder={name ? `${name}.img` : 'disk1.img'} class="mono" spellcheck="false" autocomplete="off" aria-label="File name" />
					<span class="hint {extentPathProblem(path) ? 'bad' : ''}">{extentPathProblem(path) ?? 'A new file: it is created in this folder. Remora never adopts or resizes an existing file.'} <span class="mono">{path}</span></span>
				</label>
				<label class="field">
					<span class="muted small">Size (GiB)</span>
					<input type="number" min="1" step="1" bind:value={sizeGiB} aria-label="Size in GiB" />
				</label>
			{/if}
			<label class="field">
				<span class="muted small">Block size</span>
				<select bind:value={blocksize} aria-label="Block size">
					{#each BLOCK_SIZES as b (b)}<option value={b}>{b}</option>{/each}
				</select>
			</label>
		</fieldset>
	{:else}
		<p class="hint">{start.type === 'DISK' ? 'Zvol' : 'File'}: <span class="mono">{start.backing}</span>. What an extent is made of cannot be changed here.</p>
	{/if}

	<label class="field">
		<span class="muted small">Comment <span class="muted">(optional)</span></span>
		<input bind:value={comment} maxlength={MAX_COMMENT} aria-label="Comment" />
	</label>
	<div class="row">
		<label class="check"><input type="checkbox" bind:checked={enabled} /> Enabled</label>
		<label class="check"><input type="checkbox" bind:checked={ro} /> Read-only</label>
	</div>
	{#if cutsOff && connected}
		<label class="check"><input type="checkbox" bind:checked={accept} /> <span>{connected} connected client{connected === 1 ? '' : 's'} will lose or change access to this disk. I accept that.</span></label>
	{/if}
</Frame>


<style>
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
		max-height: 11rem;
		overflow-y: auto;
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.4rem;
	}
	.folder {
		padding: 0.15rem 0.6rem;
		font-size: 0.85rem;
	}
</style>
