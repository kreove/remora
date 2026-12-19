<script lang="ts">
	/**
	 * Restore from a push replication task: copy what it sent back into a NEW dataset on this server. TrueNAS makes a pull task over the same SSH connection; Remora can
	 * start it once. The server reads everything again and refuses a dataset that exists.
	 */
	import { defaultRestoreName, defaultRestoreTarget, restoreNameProblem, restoreTargetProblem } from '#lib/replication-restore.ts';
	import type { ReplicationTask } from '#lib/replication.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		task: ReplicationTask;
		/** The other tasks' names (a new task's name must be free). */
		others: string[];
		onclose: () => void;
		/** Called with a line saying what was done. */
		ondone: (text: string) => void;
	}
	let { task, others, onclose, ondone }: Props = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let name = $state(defaultRestoreName(task));
	let target = $state(defaultRestoreTarget(task));
	let runNow = $state(true);
	let busy = $state(false);
	let message = $state<string | null>(null);

	$effect(() => {
		dialog?.showModal();
	});

	const nameProblem = $derived(restoreNameProblem(name, others));
	const targetProblem = $derived(target.trim() ? restoreTargetProblem(target.trim(), null) : null);
	const ready = $derived(!nameProblem && !!target.trim() && !targetProblem && !busy);

	interface Result {
		taskId: number | null;
		jobId: number | null;
		warning: string | null;
	}

	async function go(): Promise<void> {
		if (!ready) return;
		busy = true;
		message = null;
		const r = await postJson<Result>('/api/replication/restore', { id: task.id, name: name.trim(), targetDataset: target.trim(), runNow });
		busy = false;
		if (!r.ok) {
			message = r.message;
			return;
		}
		const base = r.data.jobId !== null ? `Restoring ${task.targetDataset} into ${target.trim()}: the copy has started.` : `The restore task ${name.trim()} was made.`;
		ondone(r.data.warning ? `${base} ${r.data.warning}` : base);
	}
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="replrest-title">
	<form class="body" onsubmit={(e) => (e.preventDefault(), void go())}>
		<h2 id="replrest-title">Restore from {task.name}</h2>
		<p class="small">
			Copies what this task sent to <strong class="mono">{task.targetDataset}</strong>{task.peer.host ? ` on ${task.peer.host}` : ''} back to this server, into a <strong>new dataset</strong>. Nothing that exists here is changed, and a dataset that
			already exists is refused. It uses the task's own SSH connection, so no login is asked for.
		</p>
		<label>
			<span>Restore into a new dataset</span>
			<input type="text" bind:value={target} autocomplete="off" spellcheck="false" class="mono" aria-invalid={!!targetProblem} />
			<small class="hint">A name that does not exist yet, below an existing dataset, like <span class="mono">{defaultRestoreTarget(task) || 'tank/restored'}</span>.</small>
			{#if targetProblem}<small class="problem">{targetProblem}</small>{/if}
		</label>
		<label>
			<span>Name of the restore task</span>
			<input type="text" bind:value={name} autocomplete="off" spellcheck="false" aria-invalid={!!nameProblem} />
			{#if nameProblem}<small class="problem">{nameProblem}</small>{/if}
		</label>
		<label class="check">
			<input type="checkbox" bind:checked={runNow} />
			<span>Start the copy now (otherwise run the new task from the list when you are ready)</span>
		</label>
		<p class="small muted">
			The new task stays in the list: it runs only by hand and can be deleted when the restore is done. If the new dataset shows as read-only afterwards (the push made the target read-only), change that in the dataset editor.
		</p>
		{#if message}<p class="error" role="alert">{message}</p>{/if}
		<div class="buttons">
			<span class="spacer"></span>
			<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
			<button type="submit" class="primary" disabled={!ready}>{busy ? 'Restoring…' : runNow ? 'Restore now' : 'Make the restore task'}</button>
		</div>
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
	.body {
		display: grid;
		gap: 0.8rem;
		padding: 1.25rem;
	}
	h2,
	p {
		margin: 0;
	}
	label {
		display: grid;
		gap: 0.25rem;
	}
	label.check {
		display: flex;
		gap: 0.5rem;
		align-items: flex-start;
	}
	input[type='text'] {
		font: inherit;
		padding: 0.4rem 0.55rem;
		border: 1px solid var(--border);
		border-radius: 6px;
		background: var(--panel-2);
		color: var(--text);
	}
	input[aria-invalid='true'] {
		border-color: var(--bad);
	}
	.small {
		font-size: 0.88rem;
	}
	.hint {
		color: var(--muted);
	}
	.problem,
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
	.primary {
		background: var(--accent);
		border-color: var(--accent);
		color: #fff;
	}
</style>
