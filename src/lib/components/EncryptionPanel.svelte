<script lang="ts">
	import type { DatasetDetail } from '#lib/datasets.ts';
	import { isPassphraseFormat } from '#lib/encryption.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		detail: DatasetDetail;
		/** Called after a lock or unlock went through, so the editor reads the dataset again. */
		onchanged: () => void;
	}

	let { detail, onchanged }: Props = $props();

	const enc = $derived(detail.encryption);
	const ownRoot = $derived(enc !== null && enc.root === detail.name);
	const passphraseKey = $derived(enc !== null && isPassphraseFormat(enc.keyFormat));
	const canAct = $derived(detail.encrypted && ownRoot && passphraseKey && detail.type === 'FILESYSTEM' && detail.name.includes('/'));

	let confirmingLock = $state(false);
	let typed = $state('');
	let passphrase = $state('');
	let busy = $state(false);
	let message = $state<string | null>(null);

	async function send(body: Record<string, unknown>) {
		busy = true;
		message = null;
		const result = await postJson('/api/datasets/encryption', body);
		busy = false;
		// the passphrase is not kept a moment longer than the request
		passphrase = '';
		if (result.ok) {
			confirmingLock = false;
			typed = '';
			onchanged();
		} else message = result.message;
	}

	const lockIt = () => send({ action: 'dataset-lock', name: detail.name, confirm: typed });
	const unlockIt = () => send({ action: 'dataset-unlock', name: detail.name, passphrase });
</script>

{#if detail.encrypted && enc}
	<section class="enc" aria-label="Encryption">
		<strong>Encryption</strong>
		<p class="small">
			<span class="badge {detail.locked ? 'warn' : 'ok'}">{detail.locked ? 'locked' : 'unlocked'}</span>
			{enc.algorithm ?? 'Encrypted'}, {enc.keyFormat ? (passphraseKey ? 'passphrase' : 'key') : 'key type unknown'}.
			{#if enc.root && !ownRoot}
				The key is kept by <span class="mono">{enc.root}</span>; this dataset locks and unlocks with it.
			{/if}
		</p>
		{#if canAct}
			{#if detail.locked}
				<p class="muted small">Locked: nothing in it can be read, and its shares and exports are off until it is unlocked.</p>
				<label>
					Passphrase
					<input
						type="password"
						bind:value={passphrase}
						autocomplete="off"
						spellcheck="false"
						onkeydown={(e) => {
							if (e.key === 'Enter') {
								e.preventDefault();
								if (passphrase && !busy) void unlockIt();
							}
						}}
					/>
				</label>
				<div class="buttons">
					<button type="button" onclick={unlockIt} disabled={busy || !passphrase}>{busy ? 'Unlocking…' : 'Unlock'}</button>
				</div>
			{:else if !confirmingLock}
				<div class="buttons">
					<button type="button" onclick={() => (confirmingLock = true)} disabled={busy}>Lock…</button>
				</div>
			{:else}
				<p class="small">
					Locking unmounts the dataset. Remora refuses while a share, app, iSCSI extent, NVMe-oF namespace or S3 bucket uses it, and never forces a folder that is open. Type
					<span class="mono">{detail.name}</span> to lock it.
				</p>
				<input
					type="text"
					bind:value={typed}
					autocomplete="off"
					spellcheck="false"
					aria-label="Type the dataset name to confirm"
					onkeydown={(e) => {
						if (e.key === 'Enter') {
							e.preventDefault();
							if (typed === detail.name && !busy) void lockIt();
						}
					}}
				/>
				<div class="buttons">
					<button type="button" class="danger" onclick={lockIt} disabled={busy || typed !== detail.name}>{busy ? 'Locking…' : 'Lock'}</button>
					<button
						type="button"
						onclick={() => {
							confirmingLock = false;
							typed = '';
							message = null;
						}}
						disabled={busy}>Cancel</button
					>
				</div>
			{/if}
		{:else if ownRoot && !passphraseKey}
			<p class="muted small">This dataset is encrypted with a key, not a passphrase. Remora could not unlock it again, so lock and unlock it in TrueNAS.</p>
		{:else if detail.type !== 'FILESYSTEM'}
			<p class="muted small">Volumes are locked and unlocked in TrueNAS.</p>
		{/if}
		{#if message}<p class="error small" role="alert">{message}</p>{/if}
	</section>
{/if}

<style>
	.enc {
		display: grid;
		gap: 0.5rem;
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 0.8rem;
		background: var(--panel-2);
	}
	.enc p {
		margin: 0;
	}
	.small {
		font-size: 0.8rem;
	}
	.buttons {
		display: flex;
		gap: 0.5rem;
	}
	label {
		display: grid;
		gap: 0.3rem;
		font-size: 0.85rem;
		font-weight: 600;
	}
</style>
