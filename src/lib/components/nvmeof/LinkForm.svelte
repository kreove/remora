<script lang="ts">
	import { postJson } from '#lib/write.ts';
	import type { NvmeResponse, NvmeSubsystem } from '#lib/nvmeof.ts';
	import Frame from '../iscsi/Frame.svelte';

	interface Props {
		nvme: NvmeResponse;
		subsystem: NvmeSubsystem;
		/** allow: let a host connect to the subsystem; offer: make the subsystem reachable on a port. */
		mode: 'allow' | 'offer';
		onclose: () => void;
		ondone: (message: string) => void;
	}
	let { nvme, subsystem, mode, onclose, ondone }: Props = $props();

	const hosts = $derived(nvme.hosts.filter((h) => !subsystem.hosts.some((x) => x.host === h.id)));
	const ports = $derived(nvme.ports.filter((p) => !subsystem.ports.some((x) => x.port === p.id)));
	let pick = $state<number | null>(null);
	let busy = $state(false);
	let error = $state<string | null>(null);

	const problem = $derived(pick === null ? (mode === 'allow' ? (hosts.length ? 'Pick a host.' : 'Every listed host is allowed already: add a host first.') : ports.length ? 'Pick a port.' : 'There is no port left: create one first.') : null);

	async function save(): Promise<void> {
		if (problem || pick === null) return;
		busy = true;
		error = null;
		const r = await postJson('/api/nvmeof', mode === 'allow' ? { action: 'host-allow', host: pick, subsys: subsystem.id } : { action: 'port-offer', port: pick, subsys: subsystem.id });
		busy = false;
		if (r.ok) ondone(mode === 'allow' ? `Host allowed on ${subsystem.name}.` : `${subsystem.name} is now offered on the port.`);
		else error = r.message;
	}
</script>

<Frame title={mode === 'allow' ? `Allow a host on ${subsystem.name}` : `Offer ${subsystem.name} on a port`} submit={mode === 'allow' ? 'Allow host' : 'Offer on port'} {busy} {error} {problem} onsubmit={save} {onclose}>
	{#if mode === 'allow'}
		<label class="field">
			<span class="muted small">Host</span>
			<select bind:value={pick} aria-label="Host">
				<option value={null}>Pick one…</option>
				{#each hosts as h (h.id)}<option value={h.id}>{h.nqn}</option>{/each}
			</select>
		</label>
		{#if subsystem.allowAnyHost}<p class="hint">This subsystem is open to any host, so the list is not checked until it is closed.</p>{/if}
	{:else}
		<label class="field">
			<span class="muted small">Port</span>
			<select bind:value={pick} aria-label="Port">
				<option value={null}>Pick one…</option>
				{#each ports as p (p.id)}<option value={p.id}>{p.transport} {p.address}{p.service ? `:${p.service}` : ''}{p.enabled ? '' : ' (off)'}</option>{/each}
			</select>
		</label>
	{/if}
</Frame>
