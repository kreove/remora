<script lang="ts">
	import { page } from '$app/state';

	// Fixed messages by code: nothing from the URL is shown as text.
	const MESSAGES: Record<string, { title: string; body: string; retry: boolean }> = {
		expired: { title: 'Sign-in took too long', body: 'The sign-in attempt expired or was started in another tab. Try again.', retry: true },
		denied: { title: 'Sign-in was refused', body: 'The identity provider refused the sign-in. If this keeps happening, check that you are assigned to the Remora app in Entra.', retry: true },
		failed: { title: 'Sign-in failed', body: 'Remora could not complete the sign-in. The server log has the details.', retry: true },
		provider: { title: 'Identity provider unreachable', body: 'Remora could not reach the identity provider. Try again in a moment.', retry: true },
		secret: { title: 'Sign-in is switched off for now', body: 'The identity provider rejected Remora’s client secret, most likely because it has expired. Whoever looks after Remora needs to create a new one and update it; the server log says how. Nothing is wrong with your account.', retry: false },
		config: { title: 'Sign-in is not set up correctly', body: 'Remora’s sign-in settings are incomplete. The server log says what is missing.', retry: false }
	};
	const message = $derived(MESSAGES[page.url.searchParams.get('code') ?? ''] ?? MESSAGES.failed!);
</script>

<svelte:head><title>{message.title} · Remora</title></svelte:head>

<main class="card">
	<h1>{message.title}</h1>
	<p class="muted">{message.body}</p>
	{#if message.retry}<a class="button" href="/auth/login">Try again</a>{/if}
</main>

<style>
	.card {
		max-width: 460px;
		margin: 15vh auto;
		padding: 2rem;
		background: var(--panel);
		border: 1px solid var(--border);
		border-radius: var(--radius);
	}
	.button {
		display: inline-block;
		margin-top: 0.5rem;
		padding: 0.5rem 1rem;
		border-radius: 6px;
		background: var(--accent);
		color: #fff;
		text-decoration: none;
	}
</style>
