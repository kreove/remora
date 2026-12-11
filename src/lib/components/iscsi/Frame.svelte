<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		title: string;
		submit: string;
		busy: boolean;
		error: string | null;
		/** Why the form can't be sent yet (shown by the caller next to the field); the button stays off while this is set. */
		problem: string | null;
		onsubmit: () => void;
		onclose: () => void;
		children: Snippet;
	}
	let { title, submit, busy, error, problem, onsubmit, onclose, children }: Props = $props();
</script>

<form class="panel editor" onsubmit={(e) => (e.preventDefault(), onsubmit())} aria-label={title}>
	<h4>{title}</h4>
	{@render children()}
	{#if problem}<p class="hint" role="status">Not ready: {problem}</p>{/if}
	{#if error}<p class="bad small" role="alert">{error}</p>{/if}
	<div class="buttons">
		<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
		<button type="submit" disabled={busy || !!problem}>{busy ? 'Saving…' : submit}</button>
	</div>
</form>

<style>
	.editor {
		display: grid;
		gap: 0.7rem;
		margin-top: 0.6rem;
	}
	h4 {
		margin: 0;
	}
	.buttons {
		display: flex;
		gap: 0.6rem;
		justify-content: flex-end;
	}
	.bad {
		color: var(--bad);
	}
	.small {
		font-size: 0.82rem;
	}
	p {
		margin: 0;
	}
	.editor :global(.field) {
		display: grid;
		gap: 0.2rem;
	}
	.editor :global(.row) {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem;
		align-items: center;
	}
	/* a row of labelled fields with a button: the button lines up with the inputs, not with the middle of label plus input */
	.editor :global(.row.bottom) {
		align-items: flex-end;
	}
	.editor :global(.check) {
		display: flex;
		gap: 0.4rem;
		align-items: center;
		font-size: 0.9rem;
	}
	.editor :global(.hint) {
		margin: 0;
		font-size: 0.82rem;
		color: var(--muted);
	}
	.editor :global(.hint.bad) {
		color: var(--bad);
	}
	.editor :global(fieldset) {
		border: 1px solid var(--border);
		border-radius: 6px;
		margin: 0;
		padding: 0.5rem 0.8rem 0.6rem;
		display: grid;
		gap: 0.5rem;
	}
	.editor :global(textarea) {
		font: inherit;
		min-height: 5rem;
	}
</style>
