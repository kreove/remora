<script lang="ts">
	import { extentPathProblem, parentOf, type BrowseResponse } from '#lib/iscsi.ts';
	import { nsFilesizeProblem, type NvmeChoices, type NvmeDeviceType, type NvmeResponse, type NvmeSubsystem } from '#lib/nvmeof.ts';
	import { postJson } from '#lib/write.ts';
	import Frame from '../iscsi/Frame.svelte';

	interface Props {
		nvme: NvmeResponse;
		choices: NvmeChoices | null;
		subsystem: NvmeSubsystem;
		onclose: () => void;
		ondone: (message: string) => void;
	}
	let { nvme, choices, subsystem, onclose, ondone }: Props = $props();

	let type = $state<NvmeDeviceType>('ZVOL');
	let zvol = $state('');
	let folder = $state('/mnt');
	let fileName = $state('');
	let listing = $state<BrowseResponse | null>(null);
	let listError = $state<string | null>(null);
	let sizeGiB = $state(10);
	let busy = $state(false);
	let error = $state<string | null>(null);

	const path = $derived(`${folder}/${fileName.trim() || `${subsystem.name}.img`}`);
	const bytes = $derived(Math.round(sizeGiB * 2 ** 30));
	const free = $derived(Object.keys(choices?.zvols ?? {}).filter((z) => !nvme.subsystems.some((s) => s.namespaces.some((n) => n.type === 'ZVOL' && n.path === z))).sort());
	const problem = $derived(
		type === 'ZVOL'
			? zvol
				? null
				: choices
					? free.length
						? 'Pick a zvol.'
						: 'TrueNAS offers no free zvol. Make one with New volume on the Datasets page first (a zvol used by iSCSI is not offered).'
					: 'Reading the zvols…'
			: (extentPathProblem(path) ?? (!(sizeGiB >= 1) ? 'The file must be at least 1 GiB.' : nsFilesizeProblem(bytes)))
	);

	$effect(() => {
		if (type !== 'FILE') return;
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
		const r = await postJson('/api/nvmeof', { action: 'ns-create', subsys: subsystem.id, type, path: type === 'ZVOL' ? zvol : path, ...(type === 'FILE' ? { filesize: bytes } : {}) });
		busy = false;
		if (r.ok) ondone(`Namespace added to ${subsystem.name}.`);
		else error = r.message;
	}
</script>

<Frame title={`Add a namespace to ${subsystem.name}`} submit="Add namespace" {busy} {error} {problem} onsubmit={save} {onclose}>
	<fieldset>
		<legend class="muted small">What holds the data</legend>
		<div class="row">
			<label class="check"><input type="radio" bind:group={type} value="ZVOL" /> A zvol</label>
			<label class="check"><input type="radio" bind:group={type} value="FILE" /> A new file</label>
		</div>
		{#if type === 'ZVOL'}
			<label class="field">
				<span class="muted small">Zvol</span>
				<select bind:value={zvol} aria-label="Zvol">
					<option value="">Pick one…</option>
					{#each free as z (z)}<option value={z}>{z}</option>{/each}
				</select>
			</label>
			<p class="hint">The namespace uses a zvol that exists already (make one with New volume on the Datasets page) and that no other namespace or iSCSI extent uses. Removing the namespace never removes the zvol.</p>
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
					{/if}
				</div>
			</div>
			<label class="field">
				<span class="muted small">File name</span>
				<input bind:value={fileName} placeholder={`${subsystem.name}.img`} class="mono" spellcheck="false" autocomplete="off" aria-label="File name" />
				<span class="hint {extentPathProblem(path) ? 'bad' : ''}">{extentPathProblem(path) ?? 'A new file: it is created in this folder. Remora never adopts or resizes an existing file.'} <span class="mono">{path}</span></span>
			</label>
			<label class="field">
				<span class="muted small">Size (GiB)</span>
				<input type="number" min="1" step="1" bind:value={sizeGiB} aria-label="Size in GiB" />
			</label>
		{/if}
	</fieldset>
	<p class="hint">The namespace is switched on at once. A connected host sees it after it rescans.</p>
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
