<svelte:head><title>Signed out · Remora</title></svelte:head>

<main class="card">
	<h1>Signed out</h1>
	<p class="muted">You signed out of Remora. Your Microsoft account stays signed in elsewhere.</p>
	<a class="button" href="/auth/login">Sign in again</a>
</main>

<style>
	.card {
		max-width: 420px;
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
