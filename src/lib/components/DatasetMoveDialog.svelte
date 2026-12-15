<script lang="ts">
	import { moveKind, originDataset, renameNameProblem } from '#lib/dataset-move.ts';
	import type { DatasetDetail } from '#lib/datasets.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		name: string;
		/** `rename` also moves: the new name may sit under another dataset of the same pool. */
		mode: 'rename' | 'promote';
		onclose: () => void;
	}

	let { name, mode, onclose }: Props = $props();

	let detail = $state<DatasetDetail | null>(null);
	let loadError = $state<string | null>(null);
	let busy = $state(false);
	let message = $state<string | null>(null);
	let dialog: HTMLDialogElement | undefined = $state();
	// svelte-ignore state_referenced_locally
	let newName = $state(name);
	let typed = $state('');
	let acceptTasks = $state(false);
	let needsTick = $state(false);

	const kind = $derived(moveKind(name, newName.trim()));
	const nameProblem = $derived(mode === 'rename' ? renameNameProblem(name, newName) : null);
	/** What the page already knows would stop it; the server decides for real (and also looks at snapshot tasks, S3, iSCSI and so on). */
	const blocker = $derived.by(() => {
		const d = detail;
		if (!d) return null;
		if (d.edit_blocked) return d.edit_blocked;
		if (d.encrypted) return 'It is encrypted. Remora does not move or promote encrypted datasets.';
		if (mode === 'promote') return d.origin ? null : 'It is not a clone, so there is nothing to promote.';
		if (d.attachments.length) return `It is in use: ${d.attachments.map((x) => `${x.type.toLowerCase()} ${x.names.slice(0, 3).join(', ')}`).join('; ')}. Take that out first: TrueNAS would not follow the new name.`;
		if (d.app_holds.length) return `Apps mount it: ${d.app_holds.map((a) => a.app).join(', ')}. Take that out first.`;
		return null;
	});
	const problem = $derived(blocker ?? nameProblem ?? (typed !== name ? `type ${name} to confirm` : null));

	async function load() {
		try {
			const res = await fetch(`/api/datasets/item?name=${encodeURIComponent(name)}`);
			const body = await res.json().catch(() => null);
			if (!res.ok) throw new Error(body?.message ?? `HTTP ${res.status}`);
			detail = body as DatasetDetail;
		} catch (err) {
			loadError = (err as Error).message;
		}
	}

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		message = null;
		busy = true;
		const result =
			mode === 'rename'
				? await postJson('/api/datasets/rename', { name, newName: newName.trim(), confirm: typed })
				: await postJson('/api/datasets/promote', { name, confirm: typed, ...(acceptTasks ? { acceptTaskSnapshots: true } : {}) });
		busy = false;
		if (result.ok) return onclose();
		message = result.message;
		if (mode === 'promote' && /Tick the box/.test(result.message)) needsTick = true;
	}

	$effect(() => {
		dialog?.showModal();
		void load();
	});
</script>

<dialog bind:this={dialog} oncancel={onclose} aria-labelledby="move-title">
	<form onsubmit={submit}>
		<h2 id="move-title">{mode === 'rename' ? 'Rename or move' : 'Promote'} {name}</h2>
		{#if !detail}
			<p class={loadError ? 'error' : 'muted'}>{loadError ?? 'Loading…'}</p>
			<div class="buttons"><span class="spacer"></span><button type="button" onclick={onclose}>Close</button></div>
		{:else}
			{#if mode === 'rename'}
				<label>
					<span>New name <span class="muted">(the whole name, in the same pool)</span></span>
					<input type="text" bind:value={newName} required maxlength="255" autocomplete="off" spellcheck="false" />
				</label>
				<p class="muted small">
					{#if nameProblem}
						{nameProblem}
					{:else if kind === 'rename'}
						Only the last part of the name changes. Its folder moves from <span class="mono">{detail.mountpoint ?? `/mnt/${name}`}</span> to <span class="mono">/mnt/{newName.trim()}</span>.
					{:else}
						It moves to another place in the pool, with everything below it. Its folder moves from <span class="mono">{detail.mountpoint ?? `/mnt/${name}`}</span> to <span class="mono">/mnt/{newName.trim()}</span>,
						and it takes the settings it inherits from the new parent.
					{/if}
				</p>
				<p class="muted small">Its snapshots keep their names and stay with it. Nothing is copied. Shares, apps, snapshot tasks, replication, iSCSI extents and the like find a dataset by its name or folder, so Remora refuses while any of them uses it: set them up again for the new name afterwards.</p>
			{:else}
				<p class="facts">
					<span class="mono">{name}</span> is a clone of <span class="mono">{detail.origin ?? 'a snapshot'}</span>. Promoting it swaps the two: the snapshot it came from, and every older snapshot of
					<span class="mono">{detail.origin ? originDataset(detail.origin) : 'the original'}</span>, move to <span class="mono">{name}</span>, and the original becomes the clone.
				</p>
				<p class="muted small">Nothing is copied or deleted, and promoting the other one again undoes it. After it the original dataset can be deleted without touching this one. A periodic snapshot task or a replication that follows the original would no longer find those snapshots.</p>
			{/if}
			{#if blocker}<p class="error" role="status">Can't do it: {blocker}</p>{/if}
			{#if mode === 'promote' && needsTick}
				<label class="check">
					<input type="checkbox" bind:checked={acceptTasks} />
					Go on anyway: the snapshot task for the original may no longer find its snapshots
				</label>
			{/if}
			<label>
				<span>Type <span class="mono">{name}</span> to confirm</span>
				<input type="text" bind:value={typed} autocomplete="off" spellcheck="false" placeholder={name} />
			</label>
			{#if message}<p class="error" role="alert">{message}</p>{/if}
			{#if problem && !blocker}<p class="muted small" role="status">Not ready: {problem}</p>{/if}
			<div class="buttons">
				<span class="spacer"></span>
				<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
				<button type="submit" class="primary" disabled={busy || !!problem || (needsTick && !acceptTasks)}>
					{busy ? 'Working…' : mode === 'promote' ? 'Promote' : kind === 'move' ? 'Move dataset' : 'Rename dataset'}
				</button>
			</div>
		{/if}
	</form>
</dialog>

<style>
	dialog {
		width: min(560px, calc(100vw - 2rem));
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--panel);
		color: var(--text);
	}
	dialog::backdrop {
		background: #0007;
	}
	form {
		display: grid;
		gap: 0.8rem;
		padding: 1.25rem;
	}
	h2 {
		margin: 0;
		font-size: 1.05rem;
		text-transform: none;
		letter-spacing: 0;
		color: var(--text);
		overflow-wrap: anywhere;
	}
	label {
		display: grid;
		gap: 0.3rem;
		font-size: 0.85rem;
		font-weight: 600;
	}
	label .muted {
		font-weight: 400;
	}
	input[type='text'] {
		font: inherit;
		font-weight: 400;
		color: inherit;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.45rem 0.6rem;
	}
	.check {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-weight: 400;
	}
	p {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.facts {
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
