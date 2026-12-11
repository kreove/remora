<script lang="ts">
	import { untrack } from 'svelte';
	import { initiatorEntryProblem, MAX_COMMENT, textProblem, type IscsiInitiatorGroup, type IscsiResponse } from '#lib/iscsi.ts';
	import { postJson } from '#lib/write.ts';
	import Frame from './Frame.svelte';

	interface Props {
		iscsi: IscsiResponse;
		/** Null: a new initiator group. */
		group: IscsiInitiatorGroup | null;
		onclose: () => void;
		ondone: (message: string) => void;
	}
	let { iscsi, group, onclose, ondone }: Props = $props();

	const start = untrack(() => group);
	let comment = $state(start?.comment ?? '');
	let text = $state(start ? start.initiators.join('\n') : '');
	let accept = $state(false);
	let busy = $state(false);
	let error = $state<string | null>(null);

	const entries = $derived(text.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean));
	const removed = $derived(start ? start.initiators.filter((x) => !entries.includes(x)) : []);
	const connected = $derived(start ? iscsi.targets.filter((t) => start.usedBy.includes(t.id)).reduce((n, t) => n + t.sessions, 0) : 0);
	const entryError = $derived(entries.map(initiatorEntryProblem).find((p) => p !== null) ?? (new Set(entries).size !== entries.length ? 'An entry is listed twice.' : null));
	const listChanged = $derived(!!start && [...entries].sort().join() !== [...start.initiators].sort().join());
	const problem = $derived(textProblem(comment, MAX_COMMENT) ?? entryError ?? (removed.length && connected && !accept ? 'Tick the box to accept disconnecting the connected clients.' : null));

	async function save(): Promise<void> {
		if (problem) return;
		busy = true;
		error = null;
		const body = start
			? { action: 'initiator-update', id: start.id, ...(comment !== start.comment ? { comment } : {}), ...(listChanged ? { initiators: entries } : {}), acceptDisconnect: accept }
			: { action: 'initiator-create', comment, initiators: entries };
		const r = await postJson('/api/iscsi', body);
		busy = false;
		if (r.ok) ondone(start ? `Initiator group ${start.id} saved.` : 'Initiator group created.');
		else error = r.message;
	}
</script>

<Frame title={start ? `Change initiator group ${start.id}` : 'New initiator group'} submit={start ? 'Save' : 'Create group'} {busy} {error} {problem} onsubmit={save} {onclose}>
	<label class="field">
		<span class="muted small">Comment <span class="muted">(optional)</span></span>
		<input bind:value={comment} maxlength={MAX_COMMENT} aria-label="Comment" />
	</label>
	<label class="field">
		<span class="muted small">Who may log in <span class="muted">(one per line: an IQN such as iqn.1998-01.com.vmware:esx1-1234, an address, or a network like 10.2.110.0/24)</span></span>
		<textarea bind:value={text} spellcheck="false" class="mono" aria-label="Initiators"></textarea>
	</label>
	<p class="hint {entryError ? 'bad' : ''}">{entryError ?? (entries.length ? `${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}.` : 'Empty: any initiator may log in through a target that uses this group.')}</p>
	{#if removed.length && connected}
		<label class="check"><input type="checkbox" bind:checked={accept} /> <span>{connected} connected client{connected === 1 ? '' : 's'} may be cut off. I accept that.</span></label>
	{/if}
</Frame>
