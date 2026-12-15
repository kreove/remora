<script lang="ts">
	import { alertMessage, formatRelative, toEpochMs } from '#lib/format.ts';
	import { getLive, levelRank } from '#lib/live.svelte.ts';
	import { alertTone } from '#lib/status.ts';
	import { getViewer } from '#lib/viewer.ts';
	import { postJson } from '#lib/write.ts';

	const live = getLive();
	const viewer = getViewer();
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);
	let showDismissed = $state(false);
	let busyUuid = $state<string | null>(null);
	let error = $state<string | null>(null);

	/** Hides an alert, or shows a dismissed one again. TrueNAS pushes the new list; nothing else changes. */
	async function change(action: 'alert-dismiss' | 'alert-restore', uuid: string): Promise<void> {
		busyUuid = uuid;
		error = null;
		const r = await postJson('/api/alerts', { action, uuid });
		busyUuid = null;
		if (!r.ok) error = r.message;
	}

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

{#if error}<p class="notice error" role="alert">{error}</p>{/if}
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
			{#if canWrite && alert.uuid}
				<button type="button" class="act" disabled={busyUuid === alert.uuid} onclick={() => change(alert.dismissed ? 'alert-restore' : 'alert-dismiss', String(alert.uuid))} title={alert.dismissed ? 'Show it among the active alerts again' : 'Hide it. TrueNAS raises it again if the problem comes back after it went away'}>{alert.dismissed ? 'Restore' : 'Dismiss'}</button>
			{/if}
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
	.act {
		margin-left: auto;
		align-self: center;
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
