<script lang="ts">
	/** Deletes one replication task (the task only). The task's name is typed again. */
	import { postJson } from '#lib/write.ts';
	import type { ReplicationTask } from '#lib/replication.ts';

	interface Props {
		task: ReplicationTask;
		onclose: () => void;
		/** Called with a line saying what was done. */
		ondone: (text: string) => void;
	}
	let { task, onclose, ondone }: Props = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let typed = $state('');
	let busy = $state(false);
	let message = $state<string | null>(null);

	$effect(() => {
		dialog?.showModal();
	});

	const ready = $derived(typed.trim() === task.name && !busy);

	async function go(): Promise<void> {
		if (!ready) return;
		busy = true;
		message = null;
		const r = await postJson('/api/replication/delete', { id: task.id, confirm: typed.trim() });
		busy = false;
		if (r.ok) ondone(`${task.name} was deleted.`);
		else message = r.message;
	}
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="repldel-title">
	<form class="body" onsubmit={(e) => (e.preventDefault(), void go())}>
		<h2 id="repldel-title">Delete {task.name}</h2>
		<p class="small">
			This removes the replication task from TrueNAS: it no longer runs, by itself or by hand. <strong>No snapshot and no dataset is deleted, on this server or on the target</strong>, and the SSH connection stays for other tasks.
			{#if task.snapshotTasks.length}The periodic snapshot tasks it was bound to keep taking snapshots.{/if}
			Making the same task again later means setting it up again, and the first run then has to find a snapshot both sides share.
		</p>
		<label>
			<span>Type the task's name, <strong>{task.name}</strong>, to confirm</span>
			<input type="text" bind:value={typed} autocomplete="off" spellcheck="false" />
		</label>
		{#if message}<p class="error" role="alert">{message}</p>{/if}
		<div class="buttons">
			<span class="spacer"></span>
			<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
			<button type="submit" class="danger" disabled={!ready}>{busy ? 'Deleting…' : 'Delete task'}</button>
		</div>
	</form>
</dialog>

<style>
	dialog {
		width: min(520px, calc(100vw - 2rem));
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
	h2,
	p {
		margin: 0;
	}
	.small {
		font-size: 0.88rem;
	}
	.error {
		color: var(--bad);
	}
	.buttons {
		display: flex;
		gap: 0.5rem;
		align-items: center;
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
	.danger {
		background: var(--bad, #c0392b);
		border-color: var(--bad, #c0392b);
		color: #fff;
	}
</style>
