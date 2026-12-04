<script lang="ts">
	import { formatRelative, toEpochMs } from '#lib/format.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import { jobTone } from '#lib/status.ts';

	const live = getLive();

	type Job = (typeof live.jobs)[number];

	function progress(job: Job): { percent: number | null; description: string | null } {
		const p = job.progress as { percent?: unknown; description?: unknown } | null | undefined;
		return {
			percent: typeof p?.percent === 'number' ? p.percent : null,
			description: typeof p?.description === 'string' && p.description ? p.description : null
		};
	}
</script>

<h1>Jobs</h1>
<p class="muted intro">
	Jobs Remora started: running, or finished in the last 10 minutes, updated as TrueNAS pushes them. TrueNAS shows other
	jobs (scrubs, replications, snapshots) only to full administrators, so they appear in the TrueNAS UI, not here.
</p>

<div class="panel list">
	{#each live.jobs as job (job.id)}
		{@const p = progress(job)}
		<article>
			<div class="line">
				<span class="badge {jobTone(job.state)}">{job.state}</span>
				<span class="title">{job.description || job.method}</span>
				<span class="muted mono small">#{job.id}</span>
			</div>
			{#if job.state === 'RUNNING' || job.state === 'WAITING'}
				<div class="bar"><span style:width="{p.percent ?? 0}%"></span></div>
			{/if}
			<div class="muted small meta">
				{#if job.description}<span class="mono">{job.method}</span>{/if}
				{#if p.description}<span>{p.description}</span>{/if}
				{#if p.percent !== null && job.state === 'RUNNING'}<span class="num">{p.percent}%</span>{/if}
				<span>started {formatRelative(toEpochMs(job.time_started))}</span>
				{#if job.time_finished}<span>finished {formatRelative(toEpochMs(job.time_finished))}</span>{/if}
			</div>
			{#if job.error}<div class="error small">{job.error}</div>{/if}
		</article>
	{:else}
		<div class="empty">No recent jobs.</div>
	{/each}
</div>

<style>
	.intro {
		margin-top: -0.5rem;
	}
	.list {
		padding: 0;
	}
	article {
		display: grid;
		gap: 0.4rem;
		padding: 0.8rem 1rem;
		border-bottom: 1px solid var(--border);
	}
	article:last-child {
		border-bottom: none;
	}
	.line {
		display: flex;
		gap: 0.7rem;
		align-items: baseline;
	}
	.title {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.small {
		font-size: 0.8rem;
	}
	.meta {
		display: flex;
		gap: 0.9rem;
		flex-wrap: wrap;
	}
	.error {
		color: var(--bad);
		overflow-wrap: anywhere;
	}
</style>
