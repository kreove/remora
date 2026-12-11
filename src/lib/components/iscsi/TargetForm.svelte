<script lang="ts">
	import { untrack } from 'svelte';
	import { authLabel, iqnOf, MAX_ALIAS, targetNameProblem, textProblem, type AuthMethod, type IscsiGroup, type IscsiResponse, type IscsiTarget } from '#lib/iscsi.ts';
	import { postJson } from '#lib/write.ts';
	import Frame from './Frame.svelte';

	interface Props {
		iscsi: IscsiResponse;
		/** Null: a new target. */
		target: IscsiTarget | null;
		onclose: () => void;
		ondone: (message: string) => void;
	}
	let { iscsi, target, onclose, ondone }: Props = $props();

	const start = untrack(() => target);
	let name = $state(start?.name ?? '');
	let alias = $state(start?.alias ?? '');
	const firstPortal = untrack(() => iscsi.portals[0]?.id);
	let groups = $state<IscsiGroup[]>(start ? start.groups.map((g) => ({ ...g })) : firstPortal !== undefined ? [{ portal: firstPortal, initiator: null, authmethod: 'NONE', auth: null }] : []);
	let accept = $state(false);
	let busy = $state(false);
	let error = $state<string | null>(null);

	const tags = $derived([...new Set(iscsi.auth.map((a) => a.tag))].sort((a, b) => a - b));
	const sameGroups = $derived(start !== null && JSON.stringify(groups) === JSON.stringify(start.groups));
	const changesIdentity = $derived(start !== null && (name !== start.name || !sameGroups));
	const connected = $derived(start?.sessions ?? 0);
	const nameError = $derived(targetNameProblem(name));
	const aliasError = $derived(textProblem(alias, MAX_ALIAS));
	const groupError = $derived.by(() => {
		if (!groups.length) return iscsi.portals.length ? 'Add at least one group.' : 'Create a portal first: a target is offered on a portal.';
		if (new Set(groups.map((g) => g.portal)).size !== groups.length) return 'A portal can appear once in a target.';
		for (const g of groups) if (g.authmethod !== 'NONE' && g.auth === null) return 'Pick the CHAP credential for each group that uses CHAP.';
		return null;
	});
	const problem = $derived(nameError ?? aliasError ?? groupError ?? (connected && changesIdentity && !accept ? 'Tick the box to accept disconnecting the connected clients.' : null));

	function addGroup(): void {
		const free = iscsi.portals.find((p) => !groups.some((g) => g.portal === p.id));
		if (free) groups.push({ portal: free.id, initiator: null, authmethod: 'NONE', auth: null });
	}
	function setMethod(g: IscsiGroup, m: AuthMethod): void {
		g.authmethod = m;
		g.auth = m === 'NONE' ? null : (g.auth ?? tags[0] ?? null);
	}

	async function save(): Promise<void> {
		if (problem) return;
		busy = true;
		error = null;
		const body = start
			? { action: 'target-update', id: start.id, ...(name !== start.name ? { name } : {}), ...(alias !== (start.alias ?? '') ? { alias } : {}), ...(!sameGroups ? { groups } : {}), acceptDisconnect: accept }
			: { action: 'target-create', name, alias, groups };
		const r = await postJson('/api/iscsi', body);
		busy = false;
		if (r.ok) ondone(start ? `Target ${name} saved.` : `Target ${name} created.`);
		else error = r.message;
	}
</script>

<Frame title={start ? `Change target ${start.name}` : 'New target'} submit={start ? 'Save' : 'Create target'} {busy} {error} {problem} onsubmit={save} {onclose}>
	<label class="field">
		<span class="muted small">Name</span>
		<input bind:value={name} class="mono" spellcheck="false" autocomplete="off" aria-label="Target name" />
		<span class="hint {nameError && name ? 'bad' : ''}">{nameError && name ? nameError : `Clients log in to ${iqnOf(iscsi.basename, name || '…')}.`}</span>
	</label>
	<label class="field">
		<span class="muted small">Alias <span class="muted">(optional)</span></span>
		<input bind:value={alias} aria-label="Alias" />
		{#if aliasError}<span class="hint bad">{aliasError}</span>{/if}
	</label>

	<fieldset>
		<legend class="muted small">Who may log in, and where</legend>
		{#each groups as g, i (i)}
			<div class="row bottom">
				<label class="field"><span class="muted small">Portal</span>
					<select bind:value={g.portal} aria-label="Portal">
						{#each iscsi.portals as p (p.id)}<option value={p.id}>{p.id}{p.comment ? ` · ${p.comment}` : ''} · {p.listen.map((l) => l.ip).join(', ')}</option>{/each}
					</select>
				</label>
				<label class="field"><span class="muted small">Initiators</span>
					<select bind:value={g.initiator} aria-label="Initiator group">
						<option value={null}>Any initiator</option>
						{#each iscsi.initiators as ig (ig.id)}<option value={ig.id}>{ig.id}{ig.comment ? ` · ${ig.comment}` : ''} ({ig.initiators.length || 'any'})</option>{/each}
					</select>
				</label>
				<label class="field"><span class="muted small">Password</span>
					<select value={g.authmethod} onchange={(e) => setMethod(g, e.currentTarget.value as AuthMethod)} aria-label="Authentication">
						<option value="NONE">None</option>
						<option value="CHAP">CHAP</option>
						<option value="CHAP_MUTUAL">Mutual CHAP</option>
					</select>
				</label>
				{#if g.authmethod !== 'NONE'}
					<label class="field"><span class="muted small">Credential</span>
						<select bind:value={g.auth} aria-label="CHAP credential">
							{#each tags as t (t)}<option value={t}>{t} · {iscsi.auth.filter((a) => a.tag === t).map((a) => a.user).join(', ')}</option>{/each}
						</select>
					</label>
				{/if}
				<button type="button" onclick={() => groups.splice(i, 1)} aria-label="Remove this group">Remove</button>
			</div>
			<p class="hint">{authLabel(g)}</p>
		{/each}
		<div class="row"><button type="button" onclick={addGroup} disabled={groups.length >= iscsi.portals.length}>Add a group</button></div>
		{#if groupError}<p class="hint bad">{groupError}</p>{/if}
	</fieldset>

	{#if connected && changesIdentity}
		<label class="check"><input type="checkbox" bind:checked={accept} /> <span>{connected} connected client{connected === 1 ? '' : 's'} will be cut off by this change. I accept that.</span></label>
	{/if}
</Frame>
