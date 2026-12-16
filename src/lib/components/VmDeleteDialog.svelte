<script lang="ts">
	/** Deletes one stopped virtual machine, with its disk volumes only if asked. The VM's name is typed again. */
	import { postJson } from '#lib/write.ts';
	import type { VmEditState } from '#lib/vm-edit.ts';

	interface Props {
		vm: { id: number; name: string };
		onclose: () => void;
		/** Called with a line saying what was done. */
		ondone: (text: string) => void;
	}
	let { vm, onclose, ondone }: Props = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let volumes = $state<string[] | null>(null);
	let loadError = $state<string | null>(null);
	let typed = $state('');
	let alsoVolumes = $state(false);
	let busy = $state(false);
	let message = $state<string | null>(null);

	$effect(() => {
		dialog?.showModal();
	});
	$effect(() => {
		void fetch(`/api/vms/edit?id=${vm.id}`)
			.then(async (r) => {
				if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { message?: string } | null)?.message ?? `HTTP ${r.status}`);
				const st = (await r.json()) as VmEditState;
				volumes = st.devices.filter((d) => d.kind === 'DISK' && d.zvol).map((d) => d.zvol as string);
			})
			.catch((err) => {
				loadError = (err as Error).message;
			});
	});

	const ready = $derived(typed.trim() === vm.name && volumes !== null && !busy);

	async function go(): Promise<void> {
		if (!ready) return;
		busy = true;
		message = null;
		try {
			const r = (await postJson('/api/vms/delete', { id: vm.id, confirm: typed.trim(), deleteVolumes: alsoVolumes })) as { volumes?: Array<{ name: string; deleted: boolean; reason?: string }> };
			const done = (r.volumes ?? []).filter((v) => v.deleted).map((v) => v.name);
			const kept = (r.volumes ?? []).filter((v) => !v.deleted);
			let text = `${vm.name} was deleted.`;
			if (done.length) text += ` Volume${done.length === 1 ? '' : 's'} deleted: ${done.join(', ')}.`;
			if (kept.length) text += ` Not deleted: ${kept.map((v) => `${v.name} (${v.reason ?? 'kept'})`).join('; ')}.`;
			ondone(text);
		} catch (err) {
			message = (err as Error).message;
		} finally {
			busy = false;
		}
	}
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="vmdel-title">
	<form class="body" onsubmit={(e) => (e.preventDefault(), void go())}>
		<h2 id="vmdel-title">Delete {vm.name}</h2>
		<p class="small">
			This removes the virtual machine and its settings from TrueNAS, and with it its devices (disks, network cards, CD-ROM, display) and Remora's saved console password for it. It cannot be undone. Installation images and other files are never touched.
		</p>
		{#if loadError}<p class="error" role="alert">Could not read its disks: {loadError}</p>
		{:else if volumes === null}<p class="muted small">Reading its disks…</p>
		{:else if volumes.length}
			<p class="small">Its disk{volumes.length === 1 ? ' is a volume' : 's are volumes'}: <span class="mono">{volumes.join(', ')}</span>.</p>
			<label class="check small"><input type="checkbox" bind:checked={alsoVolumes} /> Also delete {volumes.length === 1 ? 'this volume' : 'these volumes'}. Whatever is on {volumes.length === 1 ? 'it' : 'them'} is lost. A volume with snapshots, or used by an iSCSI extent or NVMe-oF namespace, stops the deletion.</label>
			{#if !alsoVolumes}<p class="muted small">Without this the volumes stay, and can be deleted later on the Datasets page.</p>{/if}
		{:else}
			<p class="muted small">It has no volume disks.</p>
		{/if}
		<label>
			Type the virtual machine's name, <strong>{vm.name}</strong>, to confirm
			<input type="text" bind:value={typed} autocomplete="off" spellcheck="false" />
		</label>
		{#if message}<p class="error" role="alert">{message}</p>{/if}
		<div class="buttons">
			<span class="spacer"></span>
			<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
			<button type="submit" class="danger" disabled={!ready}>{busy ? 'Deleting…' : 'Delete virtual machine'}</button>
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
	.check {
		display: flex;
		gap: 0.5rem;
		align-items: flex-start;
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
