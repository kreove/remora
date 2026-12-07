<script lang="ts">
	import { onMount } from 'svelte';
	import type { SnapshotTask } from '#lib/live.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		task: SnapshotTask;
		onclose: () => void;
		/** Called after the task is gone, with a sentence for the page. */
		ondone: (message: string) => void;
	}
	let { task, onclose, ondone }: Props = $props();

	interface Preview {
		snapshots: number;
		datasets: number;
		names: string[];
	}

	const dataset = $derived(String(task.dataset));
	let typed = $state('');
	/** Keep the removal dates of the snapshots the task made, so they are still cleaned up when they expire. */
	let keepDates = $state(true);
	let preview = $state<Preview | null>(null);
	let previewError = $state<string | null>(null);
	let busy = $state(false);
	let error = $state<string | null>(null);

	onMount(async () => {
		const r = await postJson<Preview>('/api/snapshots/tasks/delete/preview', { id: Number(task.id) });
		if (r.ok) preview = r.data;
		else previewError = r.message;
	});

	const canDelete = $derived(!busy && typed.trim() === dataset);

	async function remove(event: Event): Promise<void> {
		event.preventDefault();
		if (!canDelete) return;
		busy = true;
		error = null;
		const r = await postJson('/api/snapshots/tasks/delete', { id: Number(task.id), confirm: typed.trim(), fixateRemovalDate: keepDates });
		busy = false;
		if (r.ok) ondone(`Deleted the snapshot task for ${dataset}.`);
		else error = r.message;
	}
</script>

<form class="panel form" onsubmit={remove} aria-label="Delete the snapshot task for {dataset}">
	<h3>Delete the snapshot task for <span class="mono">{dataset}</span></h3>
	<p class="small">
		The task stops taking snapshots{task.recursive ? ' of this dataset and the ones below it' : ''}. <strong>No snapshot is deleted by this.</strong>
		{#if !task.enabled}This task is switched off already.{/if}
	</p>
	<div aria-live="polite">
		{#if preview === null && !previewError}
			<span class="muted small">Checking which snapshots it made…</span>
		{:else if previewError}
			<span class="bad small">{previewError}</span>
		{:else if preview && preview.snapshots > 0}
			<p class="small">
				<strong>{preview.snapshots} snapshot{preview.snapshots === 1 ? '' : 's'}</strong> in {preview.datasets} dataset{preview.datasets === 1 ? '' : 's'} came from this task:
				<span class="mono muted">{preview.names.slice(0, 3).join(', ')}{preview.snapshots > 3 ? ', …' : ''}</span>
			</p>
			<label class="check">
				<input type="checkbox" bind:checked={keepDates} />
				Keep their removal dates, so they are still cleaned up when they expire (recommended). Untick it and they stay until someone deletes them by hand.
			</label>
		{:else}
			<span class="muted small">No snapshot belongs to this task, so nothing is left to clean up.</span>
		{/if}
	</div>
	<label class="field">
		<span class="small">Type <code>{dataset}</code> to confirm</span>
		<input class="mono" bind:value={typed} autocomplete="off" spellcheck="false" aria-label="Dataset of the task to delete" />
	</label>
	{#if error}<p class="bad small" role="alert">{error}</p>{/if}
	<div class="buttons">
		<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
		<button type="submit" class="danger" disabled={!canDelete}>{busy ? 'Deleting…' : 'Delete task'}</button>
	</div>
</form>

<style>
	.form {
		display: grid;
		gap: 0.7rem;
		padding: 1rem 1.2rem;
		margin-bottom: 1rem;
	}
	h3 {
		margin: 0;
		font-size: 1rem;
	}
	p {
		margin: 0;
	}
	.small {
		font-size: 0.85rem;
	}
	.bad {
		color: var(--bad);
	}
	.field {
		display: grid;
		gap: 0.2rem;
		max-width: 30rem;
	}
	.check {
		display: flex;
		gap: 0.5rem;
		align-items: flex-start;
		font-size: 0.85rem;
	}
	.buttons {
		display: flex;
		gap: 0.6rem;
	}
	.danger {
		color: var(--bad);
		border-color: var(--bad);
	}
</style>
