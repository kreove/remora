<script lang="ts">
	/** Choose a boot environment for the next boot, delete one, or clone one. Activating and deleting need the name typed. */
	import { cloneNameProblem, type BootEnv } from '#lib/boot.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		mode: 'activate' | 'destroy' | 'clone';
		env: BootEnv;
		/** Every environment's name now (compared without regard to case when cloning). */
		taken: readonly string[];
		onclose: () => void;
		/** Called with a line saying what was done. */
		ondone: (text: string) => void;
	}
	let { mode, env, taken, onclose, ondone }: Props = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let typed = $state('');
	let target = $state(`${env.name}-copy`);
	let busy = $state(false);
	let message = $state<string | null>(null);

	$effect(() => {
		dialog?.showModal();
	});

	const problem = $derived(mode === 'clone' ? cloneNameProblem(target, taken) : null);
	const ready = $derived(!busy && (mode === 'clone' ? target.trim() !== '' && problem === null : typed.trim() === env.name));
	const verb = $derived(mode === 'activate' ? 'Use at the next boot' : mode === 'destroy' ? 'Delete' : 'Clone');

	async function go(): Promise<void> {
		if (!ready) return;
		busy = true;
		message = null;
		const body = mode === 'clone' ? { action: 'boot-clone', name: env.name, target: target.trim() } : { action: mode === 'activate' ? 'boot-activate' : 'boot-destroy', name: env.name, confirm: typed.trim() };
		const r = await postJson('/api/boot', body);
		busy = false;
		if (!r.ok) {
			message = r.message;
			return;
		}
		ondone(
			mode === 'activate'
				? `The next boot will use ${env.name}. Nothing changes until the server restarts.`
				: mode === 'destroy'
					? `${env.name} was deleted.`
					: `${env.name} was cloned to ${target.trim()}.`
		);
	}
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="boot-title">
	<form class="body" onsubmit={(e) => (e.preventDefault(), void go())}>
		<h2 id="boot-title">{verb}: {env.name}</h2>
		{#if mode === 'activate'}
			<p class="small">
				The server boots {env.name} the next time it starts. Nothing changes now and nothing restarts: Remora never restarts the server, you do that in TrueNAS or on the System page.
				<strong>Booting an older release than the one the pools were last upgraded under can leave it unable to use a pool whose ZFS features were upgraded.</strong> Check the pools' "ZFS features" row on the ZFS page first.
			</p>
		{:else if mode === 'destroy'}
			<p class="small">
				TrueNAS deletes the boot environment's dataset from the boot pool. It can't be undone, and you can no longer boot into it. The running one and the one chosen for the next boot are never deleted here.
			</p>
		{:else}
			<p class="small">TrueNAS makes a copy of {env.name} on the boot pool. It takes almost no space until the two differ, and it is not chosen for any boot. Use it as a safe point before a risky change.</p>
		{/if}
		{#if mode === 'clone'}
			<label>
				<span>Name of the copy</span>
				<input type="text" bind:value={target} autocomplete="off" spellcheck="false" />
			</label>
			{#if problem}<p class="error small" role="alert">{problem}</p>{/if}
		{:else}
			<label>
				<span>Type <span class="mono">{env.name}</span> to confirm</span>
				<input type="text" bind:value={typed} autocomplete="off" spellcheck="false" />
			</label>
		{/if}
		{#if message}<p class="error" role="alert">{message}</p>{/if}
		<div class="buttons">
			<span class="spacer"></span>
			<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
			<button type="submit" class="primary" disabled={!ready}>{busy ? 'Working…' : verb}</button>
		</div>
	</form>
</dialog>

<style>
	dialog {
		width: min(540px, calc(100vw - 2rem));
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
	.mono {
		font-family: var(--mono, monospace);
	}
	label {
		display: grid;
		gap: 0.3rem;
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
	.error {
		color: var(--bad);
		margin: 0;
	}
</style>
