<script lang="ts">
	/**
	 * The "encrypt the copy" choice of a push or pull dialog: a passphrase the person types twice and the tick that there is no way back without it. The parent builds the request from these
	 * values and clears them after the request (nothing is kept here).
	 */
	import { REPLICATION_KEY_NOTE } from '#lib/replicate.ts';

	let {
		where,
		enabled = $bindable(),
		passphrase = $bindable(),
		again = $bindable(),
		accepted = $bindable()
	}: { where: string; enabled: boolean; passphrase: string; again: string; accepted: boolean } = $props();
</script>

<label class="check"><input type="checkbox" bind:checked={enabled} /> Encrypt the copy {where} with a passphrase</label>
{#if enabled}
	<fieldset>
		<legend>Passphrase for the encrypted copy</legend>
		<p class="muted small">{REPLICATION_KEY_NOTE} The source dataset itself is not changed. Remora does not keep the passphrase, log it or write it in the audit log.</p>
		<label><span>Passphrase <span class="muted">(at least 8 characters)</span></span><input type="password" bind:value={passphrase} autocomplete="new-password" spellcheck="false" /></label>
		<label><span>The same passphrase again</span><input type="password" bind:value={again} autocomplete="new-password" spellcheck="false" /></label>
		<label class="check"><input type="checkbox" bind:checked={accepted} /> I know the data can not be read again without this passphrase, and that TrueNAS keeps a copy of it on the server that runs the task.</label>
	</fieldset>
{/if}

<style>
	fieldset {
		display: grid;
		gap: 0.6rem;
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 0.8rem;
		margin: 0;
	}
	label {
		display: grid;
		gap: 0.25rem;
	}
	label.check {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
	}
	.small {
		font-size: 0.8rem;
		margin: 0;
	}
	input[type='password'] {
		width: 100%;
		box-sizing: border-box;
	}
</style>
