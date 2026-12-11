<script lang="ts">
	import { hostNqnProblem, type NvmeResponse } from '#lib/nvmeof.ts';
	import { postJson } from '#lib/write.ts';
	import Frame from '../iscsi/Frame.svelte';

	interface Props {
		nvme: NvmeResponse;
		onclose: () => void;
		ondone: (message: string) => void;
	}
	let { nvme, onclose, ondone }: Props = $props();

	let nqn = $state('');
	let busy = $state(false);
	let error = $state<string | null>(null);

	const value = $derived(nqn.trim());
	const problem = $derived(hostNqnProblem(value) ?? (nvme.hosts.some((h) => h.nqn === value) ? 'That host is already listed.' : null));

	async function save(): Promise<void> {
		if (problem) return;
		busy = true;
		error = null;
		const r = await postJson('/api/nvmeof', { action: 'host-create', nqn: value });
		busy = false;
		if (r.ok) ondone('Host added. Allow it on a subsystem to let it connect.');
		else error = r.message;
	}
</script>

<Frame title="New host" submit="Add host" {busy} {error} {problem} onsubmit={save} {onclose}>
	<label class="field">
		<span class="muted small">Host NQN</span>
		<input bind:value={nqn} class="mono" spellcheck="false" autocomplete="off" placeholder="nqn.2014-08.org.nvmexpress:uuid:…" aria-label="Host NQN" />
		{#if value && hostNqnProblem(value)}<span class="hint bad">{hostNqnProblem(value)}</span>{/if}
		<span class="hint">On the host, <code>cat /etc/nvme/hostnqn</code> or <code>nvme show-hostnqn</code> prints it.</span>
	</label>
	<p class="hint">Remora adds the host with its NQN only. A DH-HMAC-CHAP key, if you want one, is set in TrueNAS: Remora never reads or sends one.</p>
</Frame>
