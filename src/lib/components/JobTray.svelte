<script lang="ts">
	import { getLive } from '#lib/live.svelte.ts';

	const live = getLive();
	let open = $state(false);

	const jobs = $derived(live.activeJobs);
	const first = $derived(jobs[0]);

	function percent(job: (typeof jobs)[number]): number | null {
		const p = (job.progress as { percent?: unknown } | null | undefined)?.percent;
		return typeof p === 'number' ? p : null;
	}

	function label(job: (typeof jobs)[number]): string {
		return String(job.description || job.method);
	}
</script>

{#if jobs.length}
	<div class="tray" class:open>
		{#if open}
			<ul>
				{#each jobs as job (job.id)}
					<li>
						<div class="row">
							<span class="name">{label(job)}</span>
							<span class="muted num">{percent(job) === null ? job.state : `${percent(job)}%`}</span>
						</div>
						<div class="bar"><span style:width="{percent(job) ?? 0}%"></span></div>
						{#if (job.progress as { description?: string } | null)?.description}
							<div class="muted small">{(job.progress as { description?: string }).description}</div>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
		<button type="button" onclick={() => (open = !open)} aria-expanded={open}>
			<span class="spinner" aria-hidden="true"></span>
			<span class="name">
				{jobs.length === 1 ? label(first!) : `${jobs.length} jobs running`}
			</span>
			{#if jobs.length === 1 && percent(first!) !== null}
				<span class="bar mini"><span style:width="{percent(first!)}%"></span></span>
			{/if}
			<span class="muted">{open ? '▾' : '▴'}</span>
		</button>
	</div>
{/if}

<style>
	.tray {
		position: fixed;
		right: 1rem;
		bottom: 1rem;
		width: min(380px, calc(100vw - 2rem));
		background: var(--panel);
		border: 1px solid var(--border);
		border-radius: var(--radius);
		box-shadow: 0 8px 24px #0003;
		z-index: 20;
	}
	button {
		all: unset;
		box-sizing: border-box;
		cursor: pointer;
		width: 100%;
		display: flex;
		align-items: center;
		gap: 0.6rem;
		padding: 0.6rem 0.8rem;
	}
	button:focus-visible {
		outline: 2px solid var(--accent);
	}
	.name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.mini {
		width: 80px;
		flex: none;
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0.6rem 0.8rem 0;
		max-height: 40vh;
		overflow: auto;
		display: grid;
		gap: 0.7rem;
		border-bottom: 1px solid var(--border);
		padding-bottom: 0.7rem;
	}
	.row {
		display: flex;
		gap: 0.5rem;
		margin-bottom: 0.25rem;
	}
	.small {
		font-size: 0.75rem;
		margin-top: 0.2rem;
	}
	.spinner {
		width: 12px;
		height: 12px;
		border: 2px solid var(--accent-soft);
		border-top-color: var(--accent);
		border-radius: 50%;
		animation: spin 0.9s linear infinite;
		flex: none;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>
