<script lang="ts">
	import { onMount } from 'svelte';
	import { checkDraft, LAYOUTS, layoutOf, sizeText, splitIntoGroups, type FreeDisk, type LayoutType } from '#lib/pool-create.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		onclose: () => void;
		/** Called after TrueNAS accepted the job, with a sentence for the page. */
		ondone: (message: string) => void;
	}
	let { onclose, ondone }: Props = $props();

	let disks = $state<FreeDisk[]>([]);
	let leftOut = $state(0);
	let taken = $state<string[]>([]);
	let loading = $state(true);
	let loadError = $state<string | null>(null);

	let name = $state('');
	let type = $state<LayoutType>('MIRROR');
	let picked = $state<string[]>([]);
	let width = $state<number | null>(null);
	let acceptNoRedundancy = $state(false);
	let confirm = $state('');
	let busy = $state(false);
	let error = $state<string | null>(null);

	async function load(): Promise<void> {
		loading = true;
		loadError = null;
		try {
			const res = await fetch('/api/zfs/pool-create', { headers: { accept: 'application/json' } });
			if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? `HTTP ${res.status}`);
			const body = (await res.json()) as { disks: FreeDisk[]; left_out: number; taken: string[] };
			disks = body.disks;
			leftOut = body.left_out;
			taken = body.taken;
			// a disk that was picked and is no longer free is dropped
			picked = picked.filter((n) => disks.some((d) => d.name === n));
		} catch (err) {
			loadError = (err as Error).message;
		} finally {
			loading = false;
		}
	}
	onMount(() => void load());

	const layout = $derived(layoutOf(type));
	const pickedDisks = $derived(disks.filter((d) => picked.includes(d.name)));
	const effectiveWidth = $derived(type === 'STRIPE' ? pickedDisks.length : (width ?? pickedDisks.length));
	const groups = $derived(splitIntoGroups(pickedDisks, effectiveWidth));
	const check = $derived(checkDraft({ name: name.trim(), type, groups: groups ?? [] }, disks, taken));
	const splitError = $derived(pickedDisks.length > 0 && !groups ? `${pickedDisks.length} disks do not divide into groups of ${effectiveWidth}.` : null);
	const problems = $derived(splitError ? [splitError] : name.trim() === '' && pickedDisks.length === 0 ? [] : check.problems);
	const typedOk = $derived(confirm.trim() === name.trim() && name.trim() !== '');
	const canCreate = $derived(!busy && !splitError && check.problems.length === 0 && typedOk && (type !== 'STRIPE' || acceptNoRedundancy));

	function toggle(n: string) {
		picked = picked.includes(n) ? picked.filter((x) => x !== n) : [...picked, n];
	}
	function pickSize(size: number) {
		const same = disks.filter((d) => d.size === size).map((d) => d.name);
		const all = same.every((n) => picked.includes(n));
		picked = all ? picked.filter((n) => !same.includes(n)) : [...new Set([...picked, ...same])];
	}
	const sizes = $derived([...new Set(disks.map((d) => d.size))].sort((a, b) => b - a));

	async function create(): Promise<void> {
		if (!canCreate || !groups) return;
		busy = true;
		error = null;
		const r = await postJson('/api/zfs/pool-create', { name: name.trim(), type, groups, confirm: confirm.trim(), acceptNoRedundancy });
		busy = false;
		if (r.ok) ondone(`Creating pool ${name.trim()}. It runs in the background: watch the job tray; the pool shows up here when TrueNAS is done.`);
		else {
			error = r.message;
			void load();
		}
	}
</script>

<form class="panel editor" onsubmit={(e) => (e.preventDefault(), void create())} aria-label="Create a pool">
	<h4>Create a pool</h4>
	<p class="small muted">Builds a new pool from disks TrueNAS reports as unused. <strong>Creating a pool erases the disks you pick.</strong> Only data groups are offered here (no cache, log, spare, special or dedup groups, no encryption): add those in TrueNAS if you need them.</p>

	{#if loading}
		<p class="muted small">Reading the free disks…</p>
	{:else if loadError}
		<p class="err small" role="alert">Could not read the free disks: {loadError}</p>
		<div class="buttons"><button type="button" onclick={onclose}>Close</button><button type="button" onclick={load}>Try again</button></div>
	{:else if disks.length === 0}
		<p class="small" role="status">TrueNAS lists no free disks.{#if leftOut > 0}{' '}{leftOut} disk{leftOut === 1 ? '' : 's'} carr{leftOut === 1 ? 'ies' : 'y'} a pool and {leftOut === 1 ? 'is' : 'are'} left out; clear {leftOut === 1 ? 'it' : 'them'} in TrueNAS first if you mean to reuse {leftOut === 1 ? 'it' : 'them'}.{/if}</p>
		<div class="buttons"><button type="button" onclick={onclose}>Close</button><button type="button" onclick={load}>Read again</button></div>
	{:else}
		<div class="row">
			<label class="field">
				<span class="small muted">Name</span>
				<input bind:value={name} maxlength="50" autocomplete="off" spellcheck="false" placeholder="tank" aria-label="Pool name" />
			</label>
			<label class="field">
				<span class="small muted">Layout</span>
				<select bind:value={type} aria-label="Layout">
					{#each LAYOUTS as l (l.type)}<option value={l.type}>{l.label}</option>{/each}
				</select>
			</label>
			{#if type !== 'STRIPE'}
				<label class="field">
					<span class="small muted">Disks per group</span>
					<input class="num" type="number" min={layout?.min ?? 1} max="64" bind:value={width} placeholder={String(pickedDisks.length || '')} aria-label="Disks per group" />
				</label>
			{/if}
		</div>
		{#if layout}<p class="small muted">{layout.survives}{type !== 'STRIPE' ? ' With more disks than one group holds, the pool gets several groups and each one can lose that many.' : ''}</p>{/if}

		<fieldset>
			<legend class="small muted">Free disks ({disks.length}){#if leftOut > 0}, {leftOut} more left out because a pool still marks {leftOut === 1 ? 'it' : 'them'}{/if}</legend>
			<div class="row sizes">
				{#each sizes as s (s)}<button type="button" class="link-button" onclick={() => pickSize(s)}>All {sizeText(s)} disks</button>{/each}
				{#if picked.length}<button type="button" class="link-button" onclick={() => (picked = [])}>Clear</button>{/if}
			</div>
			<table class="disks">
				<thead><tr><th></th><th>Disk</th><th>Model</th><th>Size</th><th>Type</th></tr></thead>
				<tbody>
					{#each disks as d (d.name)}
						<tr class:on={picked.includes(d.name)}>
							<td><input type="checkbox" checked={picked.includes(d.name)} onchange={() => toggle(d.name)} aria-label="Use {d.name}" /></td>
							<td><code>{d.name}</code></td>
							<td>{d.model || '—'}</td>
							<td>{sizeText(d.size)}</td>
							<td>{d.type}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</fieldset>

		{#if pickedDisks.length}
			<div class="summary" role="status">
				<p class="small">
					{#if groups}{groups.length === 1 ? 'One group' : `${groups.length} groups`} of {effectiveWidth} disk{effectiveWidth === 1 ? '' : 's'}, {pickedDisks.length} disks in all ({sizeText(check.rawBytes)} raw).
					{#if check.usableBytes !== null}{' '}About <strong>{sizeText(check.usableBytes)}</strong> to store data, before ZFS's own overhead.{/if}{/if}
				</p>
				{#if groups && groups.length > 1}
					<ul class="small muted">{#each groups as g, i (i)}<li>Group {i + 1}: {g.join(', ')}</li>{/each}</ul>
				{/if}
			</div>
		{/if}

		{#each problems as p, i (i)}<p class="err small" role="alert">{p}</p>{/each}
		{#if check.problems.length === 0 && !splitError}
			{#each check.warnings as w, i (i)}<p class="warn-text small" role="status">⚠ {w}</p>{/each}
		{/if}

		{#if type === 'STRIPE'}
			<label class="inline small"><input type="checkbox" bind:checked={acceptNoRedundancy} /> I know a stripe has no redundancy: one failed disk loses everything in the pool.</label>
		{/if}

		<label class="field">
			<span class="small">Type the pool name to confirm. The {pickedDisks.length || ''} picked disk{pickedDisks.length === 1 ? '' : 's'} will be erased.</span>
			<input bind:value={confirm} autocomplete="off" spellcheck="false" placeholder={name.trim() || 'pool name'} aria-label="Type the pool name to confirm" />
		</label>

		{#if error}<p class="err small" role="alert">{error}</p>{/if}
		<div class="buttons">
			<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
			<button type="submit" class="danger" disabled={!canCreate}>{busy ? 'Creating…' : `Erase ${pickedDisks.length || ''} disk${pickedDisks.length === 1 ? '' : 's'} and create pool`}</button>
		</div>
	{/if}
</form>

<style>
	.editor {
		display: grid;
		gap: 0.7rem;
		margin: 0 0 1rem;
	}
	h4 {
		margin: 0;
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem;
		align-items: end;
	}
	.field {
		display: grid;
		gap: 0.2rem;
	}
	.inline {
		display: inline-flex;
		gap: 0.5rem;
		align-items: center;
	}
	.num {
		width: 5rem;
	}
	fieldset {
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.5rem 0.7rem;
		min-width: 0;
	}
	.sizes {
		margin-bottom: 0.4rem;
		align-items: center;
	}
	.disks {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.88rem;
	}
	.disks th {
		text-align: left;
		color: var(--muted);
		font-weight: 500;
		padding: 0.2rem 0.5rem;
	}
	.disks td {
		padding: 0.25rem 0.5rem;
		border-top: 1px solid var(--border);
	}
	.disks tr.on td {
		background: var(--panel-2);
	}
	.summary p,
	.summary ul {
		margin: 0;
	}
	.summary ul {
		padding-left: 1.2rem;
	}
	.warn-text {
		margin: 0;
		color: var(--warn, #b7791f);
	}
	.err {
		margin: 0;
	}
	.buttons {
		display: flex;
		gap: 0.6rem;
		justify-content: flex-end;
		flex-wrap: wrap;
	}
	.danger {
		border-color: var(--bad, #c0392b);
	}
	@media (max-width: 760px) {
		.disks {
			font-size: 0.8rem;
		}
	}
</style>
