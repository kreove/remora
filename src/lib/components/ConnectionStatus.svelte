<script lang="ts">
	import { certificateNotice } from '#lib/certificate.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import { getViewer } from '#lib/viewer.ts';

	const live = getLive();
	const viewer = getViewer();
	const c = $derived(live.connection);

	const certNotice = $derived(certificateNotice(c.certificate));

	const label = $derived.by(() => {
		if (live.streaming === false) return 'Remora server unreachable';
		switch (c.state) {
			case 'ready':
				return 'Live';
			case 'fixtures':
				return 'Recorded fixtures';
			case 'unconfigured':
				return 'Not configured';
			case 'connecting':
			case 'authenticating':
				return 'Connecting…';
			case 'backoff':
				return 'Reconnecting…';
			default:
				return c.state;
		}
	});

	const tone = $derived(
		live.streaming === false || c.state === 'unconfigured' || (c.error && c.state !== 'ready')
			? 'bad'
			: c.state === 'ready'
				? 'ok'
				: c.state === 'fixtures'
					? 'info'
					: 'warn'
	);
</script>

<div class="status">
	<div class="line">
		<span class="dot {tone}"></span>
		<strong>{label}</strong>
	</div>
	{#if c.host}<div class="muted small mono">{c.host}</div>{/if}
	<div class="muted small">API {c.apiVersion}{c.typesGenerated ? '' : ' (types not generated)'}</div>
	{#if c.error && c.state !== 'ready'}
		<div class="error small">{c.error.message}</div>
	{/if}
	{#if c.pinWarning}
		<div class="warn small">{c.pinWarning}</div>
	{/if}
	{#if certNotice}
		<div class={certNotice.tone === 'bad' ? 'error small' : 'warn small'}>{certNotice.text}</div>
	{/if}
	{#if viewer?.isAdmin && !c.writes.enabled}
		<div class="muted small">Changes off: {c.writes.reason}</div>
	{/if}
</div>

<style>
	.status {
		display: grid;
		gap: 0.2rem;
		font-size: 0.85rem;
	}
	.line {
		display: flex;
		align-items: center;
		gap: 0.45rem;
	}
	.small {
		font-size: 0.75rem;
		overflow-wrap: anywhere;
	}
	.dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--muted);
		flex: none;
	}
	.dot.ok {
		background: var(--ok);
		box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 25%, transparent);
	}
	.dot.warn {
		background: var(--warn);
	}
	.dot.bad {
		background: var(--bad);
	}
	.dot.info {
		background: var(--info);
	}
	.error {
		color: var(--bad);
	}
	.warn {
		color: var(--warn);
	}
</style>
