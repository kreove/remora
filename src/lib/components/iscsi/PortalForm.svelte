<script lang="ts">
	import { untrack } from 'svelte';
	import { MAX_COMMENT, textProblem, type IscsiChoices, type IscsiPortal, type IscsiResponse } from '#lib/iscsi.ts';
	import { postJson } from '#lib/write.ts';
	import Frame from './Frame.svelte';

	interface Props {
		iscsi: IscsiResponse;
		choices: IscsiChoices | null;
		/** Null: a new portal. */
		portal: IscsiPortal | null;
		onclose: () => void;
		ondone: (message: string) => void;
	}
	let { iscsi, choices, portal, onclose, ondone }: Props = $props();

	const start = untrack(() => portal);
	let comment = $state(start?.comment ?? '');
	let listen = $state<string[]>(start ? start.listen.map((l) => l.ip) : []);
	let accept = $state(false);
	let busy = $state(false);
	let error = $state<string | null>(null);

	const addresses = $derived([...new Set([...(choices?.listen ?? []), ...(start?.listen.map((l) => l.ip) ?? [])])]);
	const listenChanged = $derived(!!start && [...listen].sort().join() !== start.listen.map((l) => l.ip).sort().join());
	const connected = $derived(start ? iscsi.targets.filter((t) => start.usedBy.includes(t.id)).reduce((n, t) => n + t.sessions, 0) : 0);
	const problem = $derived(textProblem(comment, MAX_COMMENT) ?? (!choices ? 'Reading the addresses…' : !listen.length ? 'Pick at least one address.' : listenChanged && connected && !accept ? 'Tick the box to accept disconnecting the connected clients.' : null));

	function toggle(ip: string): void {
		listen = listen.includes(ip) ? listen.filter((x) => x !== ip) : [...listen, ip];
	}

	async function save(): Promise<void> {
		if (problem) return;
		busy = true;
		error = null;
		const body = start
			? { action: 'portal-update', id: start.id, ...(comment !== start.comment ? { comment } : {}), ...(listenChanged ? { listen } : {}), acceptDisconnect: accept }
			: { action: 'portal-create', comment, listen };
		const r = await postJson('/api/iscsi', body);
		busy = false;
		if (r.ok) ondone(start ? `Portal ${start.id} saved.` : 'Portal created.');
		else error = r.message;
	}
</script>

<Frame title={start ? `Change portal ${start.id}` : 'New portal'} submit={start ? 'Save' : 'Create portal'} {busy} {error} {problem} onsubmit={save} {onclose}>
	<label class="field">
		<span class="muted small">Comment <span class="muted">(optional)</span></span>
		<input bind:value={comment} maxlength={MAX_COMMENT} aria-label="Comment" />
	</label>
	<fieldset>
		<legend class="muted small">Listen on (port {iscsi.port ?? 3260})</legend>
		{#each addresses as ip (ip)}
			<label class="check"><input type="checkbox" checked={listen.includes(ip)} onchange={() => toggle(ip)} /> <span class="mono">{ip}</span>{#if ip === '0.0.0.0' || ip === '::'}<span class="muted small"> every address</span>{/if}</label>
		{/each}
	</fieldset>
	{#if listenChanged && connected}
		<label class="check"><input type="checkbox" bind:checked={accept} /> <span>{connected} connected client{connected === 1 ? '' : 's'} may lose their connection. I accept that.</span></label>
	{/if}
</Frame>
