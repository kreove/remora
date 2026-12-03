<script lang="ts">
	import { alertMessage, formatRelative, toEpochMs } from '#lib/format.ts';
	import { getLive, levelRank } from '#lib/live.svelte.ts';
	import { alertTone } from '#lib/status.ts';

	const live = getLive();
	let showDismissed = $state(false);

	const alerts = $derived(
		(showDismissed ? live.alerts : live.alerts.filter((a) => !a.dismissed)).toSorted(
			(a, b) =>
				levelRank(a.level) - levelRank(b.level) ||
				(toEpochMs(b.last_occurrence ?? b.datetime) ?? 0) - (toEpochMs(a.last_occurrence ?? a.datetime) ?? 0)
		)
	);
	const dismissedCount = $derived(live.alerts.filter((a) => a.dismissed).length);
</script>

<div class="top">
	<h1>Alerts</h1>
	<label class="muted">
		<input type="checkbox" bind:checked={showDismissed} />
		Show dismissed ({dismissedCount})
	</label>
</div>

<div class="panel list">
	{#each alerts as alert (alert.uuid ?? alert.id)}
		<article class:dismissed={alert.dismissed}>
			<span class="badge {alertTone(alert.level)}">{alert.level}</span>
			<div class="body">
				<!-- Rendered as text, never HTML: alert messages can include user-controlled names. -->
				<div class="text">{alertMessage(alert)}</div>
				<div class="muted meta">
					<span class="mono">{alert.klass}</span>
					<span title={new Date(toEpochMs(alert.last_occurrence ?? alert.datetime) ?? 0).toLocaleString()}>
						{formatRelative(toEpochMs(alert.last_occurrence ?? alert.datetime))}
					</span>
					{#if alert.dismissed}<span>dismissed</span>{/if}
				</div>
			</div>
		</article>
	{:else}
		<div class="empty">No {showDismissed ? '' : 'active '}alerts.</div>
	{/each}
</div>

<style>
	.top {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 1rem;
	}
	label {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		cursor: pointer;
	}
	.list {
		padding: 0;
	}
	article {
		display: flex;
		gap: 0.8rem;
		align-items: baseline;
		padding: 0.8rem 1rem;
		border-bottom: 1px solid var(--border);
	}
	article:last-child {
		border-bottom: none;
	}
	.dismissed {
		opacity: 0.6;
	}
	.body {
		min-width: 0;
		display: grid;
		gap: 0.2rem;
	}
	.text {
		overflow-wrap: anywhere;
		white-space: pre-line;
	}
	.meta {
		display: flex;
		gap: 0.9rem;
		font-size: 0.8rem;
		flex-wrap: wrap;
	}
	.badge {
		min-width: 5.5rem;
		text-align: center;
	}
</style>
