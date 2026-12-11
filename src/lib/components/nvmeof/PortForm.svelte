<script lang="ts">
	import { DEFAULT_NVME_PORT, portNumberProblem, type NvmeChoices, type NvmeResponse } from '#lib/nvmeof.ts';
	import { postJson } from '#lib/write.ts';
	import Frame from '../iscsi/Frame.svelte';

	interface Props {
		nvme: NvmeResponse;
		choices: NvmeChoices | null;
		onclose: () => void;
		ondone: (message: string) => void;
	}
	let { nvme, choices, onclose, ondone }: Props = $props();

	let address = $state('');
	let port = $state(String(DEFAULT_NVME_PORT));
	let enabled = $state(true);
	let busy = $state(false);
	let error = $state<string | null>(null);

	const number = $derived(Number(port));
	const problem = $derived(
		!choices
			? 'Reading the addresses…'
			: !address
				? 'Pick an address.'
				: (portNumberProblem(number) ?? (nvme.ports.some((p) => p.address === address && p.service === String(number)) ? `There is already a port on ${address}:${number}.` : null))
	);

	async function save(): Promise<void> {
		if (problem) return;
		busy = true;
		error = null;
		const r = await postJson('/api/nvmeof', { action: 'port-create', address, port: number, enabled });
		busy = false;
		if (r.ok) ondone(`Port ${address}:${number} created. Offer a subsystem on it to use it.`);
		else error = r.message;
	}
</script>

<Frame title="New port (NVMe/TCP)" submit="Create port" {busy} {error} {problem} onsubmit={save} {onclose}>
	<label class="field">
		<span class="muted small">Address</span>
		<select bind:value={address} aria-label="Address">
			<option value="">Pick one…</option>
			{#each choices?.addresses ?? [] as a (a)}<option value={a}>{a}</option>{/each}
		</select>
	</label>
	<label class="field">
		<span class="muted small">Port number</span>
		<input bind:value={port} inputmode="numeric" class="mono" aria-label="Port number" />
		<span class="hint">4420 is the usual NVMe/TCP port.</span>
	</label>
	<label class="check"><input type="checkbox" bind:checked={enabled} /> Switched on</label>
	<p class="hint">TrueNAS may refuse to change a switched-on port while the service runs. RDMA and Fibre Channel ports are made in TrueNAS.</p>
</Frame>
