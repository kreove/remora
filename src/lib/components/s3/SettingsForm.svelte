<script lang="ts">
	import { untrack } from 'svelte';
	import { DEFAULT_S3_PORT, listenersProblem, MAX_LISTENERS, regionProblem, type S3Choices, type S3Listener, type S3Response } from '#lib/s3.ts';
	import { postJson } from '#lib/write.ts';
	import Frame from '../iscsi/Frame.svelte';

	interface Props {
		s3: S3Response;
		choices: S3Choices | null;
		onclose: () => void;
		ondone: (message: string) => void;
	}
	let { s3, choices, onclose, ondone }: Props = $props();

	const start = untrack(() => s3.settings!);
	let listeners = $state<S3Listener[]>(start.listeners.map((l) => ({ ...l })));
	let certificate = $state<number>(start.certificate ?? 0);
	let region = $state(start.region);
	let accept = $state(false);
	let busy = $state(false);
	let error = $state<string | null>(null);

	const same = (a: readonly S3Listener[], b: readonly S3Listener[]) => a.length === b.length && a.every((l, i) => l.address === b[i]!.address && l.port === b[i]!.port && l.tls === b[i]!.tls);
	const listenersChanged = $derived(!same(listeners, start.listeners));
	const changed = $derived(listenersChanged || (certificate || null) !== start.certificate || region !== start.region);
	const restarts = $derived(s3.service?.state === 'RUNNING' && (listenersChanged || region !== start.region));
	const problem = $derived(
		!choices
			? 'Reading the addresses…'
			: (listenersProblem(listeners, choices.addresses) ?? regionProblem(region) ?? (!changed ? 'Nothing is changed yet.' : restarts && !accept ? 'Tick the box to accept the restart.' : null))
	);

	const wildcard = $derived(choices?.addresses.includes('0.0.0.0') ? '0.0.0.0' : (choices?.addresses[0] ?? ''));

	async function save(): Promise<void> {
		if (problem) return;
		busy = true;
		error = null;
		const r = await postJson('/api/s3', { action: 'settings', listeners: listeners.map((l) => ({ address: l.address, port: l.port, tls: l.tls })), certificate: certificate || null, region, acceptRestart: accept });
		busy = false;
		if (r.ok) ondone('S3 service settings saved.');
		else error = r.message;
	}
</script>

<Frame title="S3 service settings" submit="Save" {busy} {error} {problem} onsubmit={save} {onclose}>
	<fieldset>
		<legend class="muted small">Listens on</legend>
		{#each listeners as l, i (i)}
			<div class="row">
				<select bind:value={l.address} aria-label="Address">
					{#each choices?.addresses ?? [] as a (a)}<option value={a}>{a}</option>{/each}
				</select>
				<input type="number" min="1" max="65535" bind:value={l.port} aria-label="Port" />
				<label class="check"><input type="checkbox" bind:checked={l.tls} /> <span>TLS (HTTPS)</span></label>
				<button type="button" onclick={() => listeners.splice(i, 1)}>Remove</button>
			</div>
		{:else}
			<span class="hint">Nothing listed: every address, port {DEFAULT_S3_PORT}, plain HTTP.</span>
		{/each}
		{#if listeners.length < MAX_LISTENERS}<div><button type="button" onclick={() => listeners.push({ address: wildcard, port: DEFAULT_S3_PORT, tls: false })} disabled={!choices}>Add address…</button></div>{/if}
		{#if listeners.some((l) => !l.tls)}<span class="hint">An address without TLS sends objects unencrypted.</span>{/if}
	</fieldset>
	<label class="field">
		<span class="muted small">Certificate for TLS</span>
		<select bind:value={certificate} aria-label="Certificate">
			<option value={0}>The one the TrueNAS web interface uses</option>
			{#each choices?.certificates ?? [] as c (c.id)}<option value={c.id}>{c.name}</option>{/each}
		</select>
	</label>
	<label class="field">
		<span class="muted small">Region (optional)</span>
		<input bind:value={region} class="mono" spellcheck="false" autocomplete="off" placeholder="any" aria-label="Region" />
		<span class="hint">Empty accepts whatever region a client signs for.</span>
		{#if regionProblem(region)}<span class="hint bad">{regionProblem(region)}</span>{/if}
	</label>
	{#if restarts}
		<label class="check"><input type="checkbox" bind:checked={accept} /> <span>This restarts the S3 service and interrupts transfers in progress. I accept that.</span></label>
	{/if}
</Frame>
