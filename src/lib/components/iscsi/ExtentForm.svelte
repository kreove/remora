<script lang="ts">
	import { untrack } from 'svelte';
	import { BLOCK_SIZES, extentNameProblem, extentPathProblem, MAX_COMMENT, textProblem, type ExtentType, type IscsiChoices, type IscsiExtent, type IscsiResponse } from '#lib/iscsi.ts';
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
	let path = $state('/mnt/');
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
								: 'TrueNAS offers no free zvol. Create one in the dataset editor or in TrueNAS first.'
							: 'Reading the zvols…'
					: (extentPathProblem(path) ?? (!(sizeGiB >= 1) ? 'The file must be at least 1 GiB.' : bytes % blocksize !== 0 ? 'The size must be a multiple of the block size.' : null)))
	);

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
				<p class="hint">Remora uses a zvol that exists already (it never makes or removes one) and that is not an extent yet.</p>
			{:else}
				<label class="field">
					<span class="muted small">File</span>
					<input bind:value={path} class="mono" spellcheck="false" autocomplete="off" aria-label="File path" />
					<span class="hint {path !== '/mnt/' && extentPathProblem(path) ? 'bad' : ''}">{path !== '/mnt/' && extentPathProblem(path) ? extentPathProblem(path) : 'A file that does not exist yet, in an existing folder. Remora never adopts or resizes an existing file.'}</span>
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
