<script lang="ts">
	import { routeDraftOf, routeProblems } from '#lib/net-edit.ts';
	import type { StaticRoute } from '#lib/network.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		/** Null: a new route. */
		route: StaticRoute | null;
		/** Delete this route (asks first). */
		removing?: boolean;
		onclose: (changed: boolean) => void;
	}
	let { route, removing = false, onclose }: Props = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let busy = $state(false);
	let message = $state<string | null>(null);

	// svelte-ignore state_referenced_locally
	const start = route ? routeDraftOf(route) : { destination: '', gateway: '', description: '' };
	let destination = $state(start.destination);
	let gateway = $state(start.gateway);
	let description = $state(start.description);

	const draft = $derived({ destination: destination.trim(), gateway: gateway.trim(), description: description.trim() });
	const problem = $derived(routeProblems(draft)[0] ?? (route && draft.destination === start.destination && draft.gateway === start.gateway && draft.description === start.description ? 'Nothing is changed yet.' : null));

	async function save(e?: SubmitEvent) {
		e?.preventDefault();
		if (!removing && problem) return;
		busy = true;
		message = null;
		const body = removing ? { action: 'route-delete', id: route!.id } : route ? { action: 'route-update', id: route.id, route: draft } : { action: 'route-create', route: draft };
		const r = await postJson('/api/network', body);
		busy = false;
		if (!r.ok) {
			message = r.message;
			return;
		}
		onclose(true);
	}

	$effect(() => {
		dialog?.showModal();
	});
</script>

<dialog bind:this={dialog} oncancel={(e) => (busy ? e.preventDefault() : onclose(false))} aria-labelledby="route-title">
	{#if removing && route}
		<div class="body">
			<h2 id="route-title">Delete the route to {route.destination}?</h2>
			<p>Traffic for <span class="mono">{route.destination}</span> stops going through <span class="mono">{route.gateway}</span> and follows the default gateway instead. It applies at once.</p>
			{#if message}<p class="error" role="alert">{message}</p>{/if}
			<div class="buttons">
				<span class="spacer"></span>
				<button type="button" onclick={() => onclose(false)} disabled={busy}>Keep it</button>
				<button type="button" class="danger" onclick={() => save()} disabled={busy}>{busy ? 'Deleting…' : 'Delete route'}</button>
			</div>
		</div>
	{:else}
		<form onsubmit={save}>
			<h2 id="route-title">{route ? `Route to ${route.destination}` : 'New static route'}</h2>
			<p class="muted small">Sends traffic for one network through a gateway on a network this server is on. Applied at once. The default route is the gateway in the settings, not a route here.</p>
			<label>
				Destination <span class="muted">(a network like 10.5.0.0/16, or one address)</span>
				<input type="text" bind:value={destination} autocomplete="off" spellcheck="false" />
			</label>
			<label>
				Gateway
				<input type="text" bind:value={gateway} autocomplete="off" spellcheck="false" />
			</label>
			<label>
				Note <span class="muted">(optional)</span>
				<input type="text" bind:value={description} maxlength="200" autocomplete="off" />
			</label>
			{#if message}<p class="error" role="alert">{message}</p>{/if}
			{#if problem && (destination || gateway)}<p class="muted small" role="status">Not ready: {problem}</p>{/if}
			<div class="buttons">
				<span class="spacer"></span>
				<button type="button" onclick={() => onclose(false)} disabled={busy}>Cancel</button>
				<button type="submit" class="primary" disabled={busy || !!problem}>{busy ? 'Saving…' : route ? 'Save' : 'Add route'}</button>
			</div>
		</form>
	{/if}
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
	form,
	.body {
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
	p {
		margin: 0;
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
		font-family: var(--mono);
		font-weight: 400;
		color: inherit;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.45rem 0.6rem;
	}
	.small {
		font-size: 0.8rem;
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
	.danger {
		background: var(--bad);
		border-color: var(--bad);
		color: #fff;
	}
	.error {
		color: var(--bad);
	}
</style>
