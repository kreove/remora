<script lang="ts">
	/** Makes a copy of one stopped virtual machine under a name the person types. */
	import { postJson } from '#lib/write.ts';
	import { vmNameProblem } from '#lib/vm-create.ts';

	interface Props {
		vm: { id: number; name: string };
		/** The names in use now (compared without regard to case). */
		taken: readonly string[];
		onclose: () => void;
		/** Called with a line saying what was done. */
		ondone: (text: string) => void;
	}
	let { vm, taken, onclose, ondone }: Props = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let name = $state(`${vm.name}_copy`);
	let busy = $state(false);
	let message = $state<string | null>(null);

	$effect(() => {
		dialog?.showModal();
	});

	const problem = $derived.by(() => {
		const n = name.trim();
		if (n === '') return null;
		return vmNameProblem(n) ?? (taken.some((t) => t.toLowerCase() === n.toLowerCase()) ? 'A virtual machine with that name exists already.' : null);
	});
	const ready = $derived(name.trim() !== '' && problem === null && !busy);

	async function go(): Promise<void> {
		if (!ready) return;
		busy = true;
		message = null;
		const r = await postJson('/api/vms/clone', { id: vm.id, name: name.trim() });
		busy = false;
		if (!r.ok) {
			message = r.message;
			return;
		}
		ondone(`${vm.name} was cloned to ${name.trim()}. The copy is stopped; check its devices before starting it.`);
	}
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="vmclone-title">
	<form class="body" onsubmit={(e) => (e.preventDefault(), void go())}>
		<h2 id="vmclone-title">Clone {vm.name}</h2>
		<p class="small">
			TrueNAS makes a new virtual machine from {vm.name}: its settings and devices. It is not started. Each disk that is a volume is copied to a new volume, which takes the same space again. TrueNAS also leaves a snapshot named after the copy on the original volume, and that snapshot has to be deleted before the original volume can be. Look at the copy's devices before you start it: two machines must not share an image file or a display port.
		</p>
		<label>
			<span>Name of the copy</span>
			<input type="text" bind:value={name} autocomplete="off" spellcheck="false" />
		</label>
		{#if problem}<p class="error small" role="alert">{problem}</p>{/if}
		{#if message}<p class="error" role="alert">{message}</p>{/if}
		<div class="buttons">
			<span class="spacer"></span>
			<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
			<button type="submit" class="primary" disabled={!ready}>{busy ? 'Cloning…' : 'Clone virtual machine'}</button>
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
</style>
