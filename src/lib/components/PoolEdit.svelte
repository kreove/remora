<script lang="ts">
	import { onMount } from 'svelte';
	import { sizeText, splitIntoGroups, type FreeDisk } from '#lib/pool-create.ts';
	import { checkEdit, dataLayout, describeEdit, editBlocked, findVdev, needsNoRedundancyTick, NEEDS_TYPED_NAME, vdevLabel, type EditAction, type PoolEditInput } from '#lib/pool-edit.ts';
	import type { ZfsPool } from '#lib/zfs.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		pool: ZfsPool;
		/** What the person started with; the add-… actions can be switched in the form. */
		action: EditAction;
		/** The disk or group the action is about (replace, offline, online, attach, detach, remove). */
		guid?: string;
		onclose: () => void;
		/** Called after TrueNAS accepted the change, with a sentence for the page. */
		ondone: (message: string) => void;
	}
	let { pool, action: initialAction, guid, onclose, ondone }: Props = $props();

	let chosen = $state<EditAction | null>(null);
	const action = $derived(chosen ?? initialAction);
	const ADDS: EditAction[] = ['add-data', 'add-log', 'add-cache', 'add-spare'];
	const needsDisks = $derived(ADDS.includes(action) || action === 'replace' || action === 'attach');
	const multi = $derived(ADDS.includes(action));

	let disks = $state<FreeDisk[]>([]);
	let leftOut = $state(0);
	let loading = $state(false);
	let loadError = $state<string | null>(null);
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
			const body = (await res.json()) as { disks: FreeDisk[]; left_out: number };
			disks = body.disks;
			leftOut = body.left_out;
			picked = picked.filter((n) => disks.some((d) => d.name === n));
		} catch (err) {
			loadError = (err as Error).message;
		} finally {
			loading = false;
		}
	}
	onMount(() => {
		if (needsDisks) void load();
	});

	const found = $derived(guid ? findVdev(pool, guid) : null);
	const target = $derived(found ? vdevLabel(found.vdev) : '');
	const layout = $derived(dataLayout(pool));
	const existingWidth = $derived(Math.max(1, pool.groups.find((g) => g.role === 'data')?.vdevs[0]?.children.length ?? 1));
	const pickedDisks = $derived(disks.filter((d) => picked.includes(d.name)));
	const effectiveWidth = $derived(layout === 'STRIPE' ? pickedDisks.length : (width ?? existingWidth));
	const groups = $derived(action === 'add-data' ? splitIntoGroups(pickedDisks, effectiveWidth) : null);
	const splitError = $derived(action === 'add-data' && pickedDisks.length > 0 && !groups ? `${pickedDisks.length} disks do not divide into groups of ${effectiveWidth}.` : null);
	const enable = $derived(pool.autotrim !== 'on');

	const input = $derived.by((): PoolEditInput => {
		const base = { pool: pool.name, action, confirm: confirm.trim(), acceptNoRedundancy };
		if (action === 'add-data') return { ...base, groups: groups ?? [] };
		if (action === 'add-log' || action === 'add-cache' || action === 'add-spare') return { ...base, disks: picked };
		if (action === 'replace' || action === 'attach') return { ...base, guid, disk: picked[0] };
		if (action === 'autotrim') return { ...base, enable };
		return { ...base, guid };
	});
	const check = $derived(checkEdit(input, pool, disks));
	const blocked = $derived(splitError ?? editBlocked(input, pool, disks));
	const showProblems = $derived(!needsDisks || picked.length > 0);
	const typed = $derived(NEEDS_TYPED_NAME.has(action));
	const needsTick = $derived(needsNoRedundancyTick(input, pool));
	const canSubmit = $derived(!busy && !loading && blocked === null);

	function toggle(n: string): void {
		if (multi) picked = picked.includes(n) ? picked.filter((x) => x !== n) : [...picked, n];
		else picked = picked.includes(n) ? [] : [n];
	}

	const TITLES: Record<EditAction, string> = {
		'add-data': 'Add a data group',
		'add-log': 'Add a log device',
		'add-cache': 'Add a cache device',
		'add-spare': 'Add a spare',
		remove: 'Remove a device',
		replace: 'Replace a disk',
		offline: 'Take a disk offline',
		online: 'Bring a disk online',
		attach: 'Attach a disk to a mirror',
		detach: 'Detach a disk from its mirror',
		autotrim: 'Automatic TRIM'
	};
	const SUBMIT: Record<EditAction, string> = {
		'add-data': 'Add the group',
		'add-log': 'Add the log device',
		'add-cache': 'Add the cache device',
		'add-spare': 'Add the spare',
		remove: 'Remove it',
		replace: 'Replace the disk',
		offline: 'Take it offline',
		online: 'Bring it online',
		attach: 'Attach the disk',
		detach: 'Detach the disk',
		autotrim: 'Change it'
	};
	const submitLabel = $derived(action === 'autotrim' ? (enable ? 'Turn it on' : 'Turn it off') : SUBMIT[action]);

	async function submit(): Promise<void> {
		if (!canSubmit) return;
		busy = true;
		error = null;
		const body: Record<string, unknown> = { pool: pool.name, action, confirm: confirm.trim(), acceptNoRedundancy };
		if (action === 'add-data') body.groups = groups;
		else if (action === 'add-log' || action === 'add-cache' || action === 'add-spare') body.disks = picked;
		else if (action === 'replace' || action === 'attach') {
			body.guid = guid;
			body.disk = picked[0];
		} else if (action === 'autotrim') body.enable = enable;
		else body.guid = guid;
		const r = await postJson('/api/zfs/pool-edit', body);
		busy = false;
		if (r.ok) ondone(`${describeEdit(input, pool)}: TrueNAS accepted it. Longer changes run in the background (watch the job tray); the layout above updates when they finish.`);
		else {
			error = r.message;
			if (needsDisks) void load();
		}
	}
</script>

<form class="panel editor" onsubmit={(e) => (e.preventDefault(), void submit())} aria-label="{TITLES[action]} in {pool.name}">
	<h4>{TITLES[action]} <span class="muted small">in {pool.name}{target ? `: ${target}` : ''}</span></h4>

	{#if ADDS.includes(action)}
		<label class="field">
			<span class="small muted">What to add</span>
			<select value={action} onchange={(e) => ((chosen = e.currentTarget.value as EditAction), (picked = []))} aria-label="What to add">
				<option value="add-data">A data group (more space)</option>
				<option value="add-log">A log device (faster synchronous writes)</option>
				<option value="add-cache">A cache device (second-level read cache)</option>
				<option value="add-spare">A spare (takes over when a disk fails)</option>
			</select>
		</label>
	{/if}

	{#if action === 'add-data'}
		<p class="small muted">Grows the pool with another group of disks in the same layout ({layout ?? 'unknown'}). <strong>It erases the disks you pick, and a data group can not be removed from the pool again.</strong> If the new group fails, the whole pool is lost.</p>
	{:else if action === 'add-log'}
		<p class="small muted">A log device holds the intent log for synchronous writes (NFS and databases). Use fast SSDs, ideally two as a mirror. <strong>It erases the disk.</strong> It can be removed again later.</p>
	{:else if action === 'add-cache'}
		<p class="small muted">A cache device holds a second-level read cache. Use a fast SSD. <strong>It erases the disk.</strong> It can be removed again later.</p>
	{:else if action === 'add-spare'}
		<p class="small muted">A spare takes over automatically when a disk of the pool fails. <strong>It erases the disk.</strong> It can be removed again later.</p>
	{:else if action === 'replace'}
		<p class="small muted">Copies the data of <code>{target}</code> onto a free disk (a resilver, which can take hours) and then takes the old disk out of the pool. <strong>It erases the new disk.</strong></p>
	{:else if action === 'attach'}
		<p class="small muted">Adds a disk to <code>{target}</code> so it holds one more copy of the data (a resilver, which can take hours). <strong>It erases the new disk.</strong></p>
	{:else if action === 'detach'}
		<p class="small muted">Takes <code>{target}</code> out of its mirror. The disk keeps its data but leaves the pool; the mirror has one copy less.</p>
	{:else if action === 'offline'}
		<p class="small muted">Takes <code>{target}</code> out of service without removing it, for example before pulling it. The group keeps working with one disk fewer, and the disk is brought up to date when you bring it online again.</p>
	{:else if action === 'online'}
		<p class="small muted">Brings <code>{target}</code> back. It is brought up to date with what was written while it was away.</p>
	{:else if action === 'remove'}
		<p class="small muted">Removes <code>{target}</code> from the pool. Nothing is lost: log, cache and spare devices hold no pool data. The disk is free to use again afterwards.</p>
	{:else}
		<p class="small muted">Automatic TRIM tells SSDs which blocks the pool no longer uses. It helps SSDs and does nothing for hard disks. This turns it <strong>{enable ? 'on' : 'off'}</strong> for {pool.name} (now {pool.autotrim}).</p>
	{/if}

	{#if needsDisks}
		{#if loading}
			<p class="muted small">Reading the free disks…</p>
		{:else if loadError}
			<p class="err small" role="alert">Could not read the free disks: {loadError}</p>
			<div class="buttons"><button type="button" onclick={onclose}>Close</button><button type="button" onclick={load}>Try again</button></div>
		{:else if disks.length === 0}
			<p class="small" role="status">TrueNAS lists no free disks.{#if leftOut > 0}{' '}{leftOut} disk{leftOut === 1 ? '' : 's'} still carr{leftOut === 1 ? 'ies' : 'y'} a pool and {leftOut === 1 ? 'is' : 'are'} left out.{/if}</p>
		{:else}
			{#if action === 'add-data' && layout !== 'STRIPE'}
				<label class="field">
					<span class="small muted">Disks per group</span>
					<input class="num" type="number" min="1" max="64" bind:value={width} placeholder={String(existingWidth)} aria-label="Disks per group" />
				</label>
			{/if}
			<fieldset>
				<legend class="small muted">Free disks ({disks.length}){#if leftOut > 0}, {leftOut} more left out because a pool still marks {leftOut === 1 ? 'it' : 'them'}{/if}. {multi ? 'Pick one or more.' : 'Pick one.'}</legend>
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
			{#if action === 'add-data' && groups && groups.length > 1}
				<ul class="small muted">{#each groups as g, i (i)}<li>Group {i + 1}: {g.join(', ')}</li>{/each}</ul>
			{/if}
		{/if}
	{/if}

	{#if splitError}<p class="err small" role="alert">{splitError}</p>{/if}
	{#if showProblems}
		{#each check.problems as p, i (i)}<p class="err small" role="alert">{p}</p>{/each}
		{#if check.problems.length === 0 && !splitError}
			{#each check.warnings as w, i (i)}<p class="warn-text small" role="status">⚠ {w}</p>{/each}
		{/if}
	{/if}

	{#if needsTick}
		<label class="inline small"><input type="checkbox" bind:checked={acceptNoRedundancy} /> I know this leaves {action === 'detach' ? 'the mirror with one disk and no redundancy' : 'a group with no redundancy: one failed disk loses everything in the pool'}.</label>
	{/if}

	{#if typed}
		<label class="field">
			<span class="small">Type the pool name to confirm.{#if needsDisks && picked.length}{' '}The {picked.length} picked disk{picked.length === 1 ? '' : 's'} will be erased.{/if}</span>
			<input bind:value={confirm} autocomplete="off" spellcheck="false" placeholder={pool.name} aria-label="Type the pool name to confirm" />
		</label>
	{/if}

	{#if error}<p class="err small" role="alert">{error}</p>{/if}
	<div class="buttons">
		<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
		<button type="submit" class:danger={typed} disabled={!canSubmit}>{busy ? 'Working…' : submitLabel}</button>
	</div>
</form>

<style>
	.editor {
		display: grid;
		gap: 0.7rem;
		margin: 0.6rem 0 1rem;
	}
	h4 {
		margin: 0;
	}
	p {
		margin: 0;
	}
	.field {
		display: grid;
		gap: 0.2rem;
		max-width: 28rem;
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
		margin: 0;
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
	ul {
		margin: 0;
		padding-left: 1.2rem;
	}
	.warn-text {
		color: var(--warn, #b7791f);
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
