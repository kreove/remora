<script lang="ts">
	import { untrack } from 'svelte';
	import { subsysNameProblem, type NvmeResponse, type NvmeSubsystem } from '#lib/nvmeof.ts';
	import { postJson } from '#lib/write.ts';
	import Frame from '../iscsi/Frame.svelte';

	interface Props {
		nvme: NvmeResponse;
		/** Null: a new subsystem. */
		subsystem: NvmeSubsystem | null;
		onclose: () => void;
		ondone: (message: string) => void;
	}
	let { nvme, subsystem, onclose, ondone }: Props = $props();

	const start = untrack(() => subsystem);
	let name = $state(start?.name ?? '');
	let open = $state(start?.allowAnyHost ?? false);
	let accept = $state(false);
	let busy = $state(false);
	let error = $state<string | null>(null);

	const listed = $derived(new Set((start?.hosts ?? []).map((h) => h.nqn)));
	const locksOut = $derived(!!start && start.allowAnyHost && !open ? nvme.sessions.filter((s) => s.subsystem === start.id && !listed.has(s.hostnqn)).length : 0);
	const changed = $derived(!start || name !== start.name || open !== start.allowAnyHost);
	const problem = $derived(
		subsysNameProblem(name) ??
			(nvme.subsystems.some((s) => s.id !== start?.id && s.name.toLowerCase() === name.toLowerCase()) ? `There is already a subsystem called ${name}.` : null) ??
			(!changed ? 'Nothing is changed yet.' : locksOut && !accept ? 'Tick the box to accept disconnecting the connected hosts.' : null)
	);

	async function save(): Promise<void> {
		if (problem) return;
		busy = true;
		error = null;
		const body = start
			? { action: 'subsys-update', id: start.id, ...(name !== start.name ? { name } : {}), ...(open !== start.allowAnyHost ? { allowAnyHost: open } : {}), acceptDisconnect: accept }
			: { action: 'subsys-create', name, allowAnyHost: open };
		const r = await postJson('/api/nvmeof', body);
		busy = false;
		if (r.ok) ondone(start ? `Subsystem ${name} saved.` : `Subsystem ${name} created. Add a namespace, offer it on a port and allow a host to use it.`);
		else error = r.message;
	}
</script>

<Frame title={start ? `Change subsystem ${start.name}` : 'New subsystem'} submit={start ? 'Save' : 'Create subsystem'} {busy} {error} {problem} onsubmit={save} {onclose}>
	<label class="field">
		<span class="muted small">Name</span>
		<input bind:value={name} class="mono" spellcheck="false" autocomplete="off" aria-label="Subsystem name" />
		{#if name && subsysNameProblem(name)}<span class="hint bad">{subsysNameProblem(name)}</span>{/if}
		{#if !start && nvme.basenqn}<span class="hint">Hosts connect to <span class="mono">{nvme.basenqn}:{name || '<name>'}</span>.</span>{/if}
	</label>
	<label class="check"><input type="checkbox" bind:checked={open} /> <span>Open to any host (no check on who connects)</span></label>
	{#if open}<p class="hint bad">Any machine that can reach a port of this subsystem can connect and read and write its disks. NVMe/TCP here has no password. Leave this off and allow hosts by their NQN instead, unless the network is closed.</p>{/if}
	{#if locksOut}
		<label class="check"><input type="checkbox" bind:checked={accept} /> <span>{locksOut} connected host{locksOut === 1 ? ' is' : 's are'} not on the list and will be cut off. I accept that.</span></label>
	{/if}
</Frame>
