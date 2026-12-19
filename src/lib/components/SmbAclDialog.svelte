<script lang="ts">
	/**
	 * The share-level permissions of one SMB share (TrueNAS's "Share permissions"): who may open the share, and with what level. The whole list is sent at once; the server reads it again and checks
	 * everything (names exist, no one twice, something changed). A list that would let nobody in needs a tick.
	 */
	import {
		ENTRY_TYPES,
		EVERYONE_SID,
		MAX_ENTRIES,
		PERM_LABEL,
		SHARE_PERMS,
		identityOf,
		locksEveryoneOut,
		whoLabel,
		type EntryInput,
		type EntryType,
		type ShareAclEntry,
		type SharePerm,
		type WhoInput
	} from '#lib/smb-acl.ts';
	import { postJson } from '#lib/write.ts';

	let { share, onclose, ondone }: { share: string; onclose: () => void; ondone: (text: string) => void } = $props();

	interface Row {
		id: number;
		perm: SharePerm | 'CUSTOM' | '';
		type: EntryType;
		/** How TrueNAS named an entry that is already there, or Everyone; null for one still to be picked by name. */
		who: WhoInput | null;
		label: string;
		kind: 'user' | 'group';
		name: string;
		/** An entry TrueNAS names only by a name: it can't be sent back, so it has to be removed. */
		broken: boolean;
	}

	let dialog: HTMLDialogElement | undefined = $state();
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let problems = $state<string[]>([]);
	let names = $state<{ users: Array<{ name: string; hint: string }>; groups: Array<{ name: string; hint: string }> } | null>(null);
	let rows = $state<Row[]>([]);
	let original = $state('');
	let next = 1;
	let busy = $state(false);
	let message = $state<string | null>(null);
	let acceptNoAccess = $state(false);

	const listId = `acl-${Math.random().toString(36).slice(2, 8)}`;

	$effect(() => {
		dialog?.showModal();
	});

	const rowFrom = (e: ShareAclEntry): Row => ({ id: next++, perm: e.perm, type: e.type, who: identityOf(e.who), label: whoLabel(e.who), kind: 'user', name: '', broken: identityOf(e.who) === null });

	async function load(): Promise<void> {
		try {
			const res = await fetch(`/api/shares/smb-acl?name=${encodeURIComponent(share)}`);
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				loadError = data.message ?? 'The permissions could not be read.';
				return;
			}
			names = data.names;
			problems = data.problems ?? [];
			if (!data.entries) {
				loadError = problems[0] ?? 'The permissions could not be read.';
				return;
			}
			rows = (data.entries as ShareAclEntry[]).map(rowFrom);
			original = serialize();
		} catch {
			loadError = 'The permissions could not be read.';
		} finally {
			loading = false;
		}
	}
	void load();

	const serialize = (): string => JSON.stringify(rows.map((r) => [r.perm, r.type, r.who ?? [r.kind, r.name.trim()]]));
	const changed = $derived(!loading && serialize() !== original);

	function entries(): EntryInput[] | null {
		const out: EntryInput[] = [];
		for (const r of rows) {
			if (r.perm === '' || r.perm === 'CUSTOM') return null;
			const who: WhoInput | null = r.who ?? (r.name.trim() ? (r.kind === 'user' ? { user: r.name.trim() } : { group: r.name.trim() }) : null);
			if (!who) return null;
			out.push({ perm: r.perm, type: r.type, who });
		}
		return out;
	}

	const request = $derived(entries());
	const noAccess = $derived(request !== null && request.length > 0 && locksEveryoneOut(request));
	const why = $derived.by(() => {
		if (loading || loadError) return null;
		if (rows.length === 0) return 'A share needs at least one entry.';
		if (rows.length > MAX_ENTRIES) return `At most ${MAX_ENTRIES} entries.`;
		const broken = rows.find((r) => r.broken);
		if (broken) return `Remove the entry for ${broken.label}: TrueNAS gave no id for it, so Remora can not send it back.`;
		if (rows.some((r) => r.perm === 'CUSTOM' || r.perm === '')) return 'Pick a level for every entry (a Custom one has to be replaced).';
		if (rows.some((r) => !r.who && !r.name.trim())) return 'Give a name for every new entry.';
		if (!changed) return 'Nothing is changed yet.';
		if (noAccess && !acceptNoAccess) return 'Tick the box that nobody could get in.';
		return null;
	});

	function add(kind: 'user' | 'group'): void {
		rows.push({ id: next++, perm: 'READ', type: 'ALLOWED', who: null, label: '', kind, name: '', broken: false });
	}
	function addEveryone(): void {
		rows.push({ id: next++, perm: 'READ', type: 'ALLOWED', who: { sid: EVERYONE_SID }, label: 'Everyone', kind: 'user', name: '', broken: false });
	}
	function remove(id: number): void {
		rows = rows.filter((r) => r.id !== id);
	}

	async function go(): Promise<void> {
		if (why || !request) return;
		busy = true;
		message = null;
		const r = await postJson('/api/shares/smb-acl', { share, entries: request, acceptNoAccess });
		busy = false;
		if (!r.ok) {
			message = r.message;
			return;
		}
		ondone(`The permissions of ${share} were changed.`);
	}
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="acl-title">
	<form class="body" onsubmit={(e) => (e.preventDefault(), void go())}>
		<h2 id="acl-title">Share permissions: <span class="mono">{share}</span></h2>
		<p class="muted small">
			Who may open this SMB share, and with what level. A person also needs the folder's own permissions (the Files page and the dataset editor change those); where the two differ, the stricter one wins. A refusal
			beats a grant. New connections follow the list; a connection that is already open may keep what it had until it reconnects.
		</p>

		{#if loading}
			<p class="muted">Reading the permissions…</p>
		{:else if loadError}
			<p class="error" role="alert">{loadError}</p>
		{:else}
			{#each problems as p (p)}<p class="warn small" role="status">{p}</p>{/each}
			<div class="list">
				{#each rows as r (r.id)}
					<div class="row">
						<select bind:value={r.type} aria-label="Allow or deny">
							{#each ENTRY_TYPES as t (t)}<option value={t}>{t === 'ALLOWED' ? 'Allow' : 'Deny'}</option>{/each}
						</select>
						{#if r.who || r.broken}
							<span class="who" title={r.label}>{r.label}{#if r.broken} <span class="warn small">(can not be kept)</span>{/if}</span>
						{:else}
							<span class="newwho">
								<select bind:value={r.kind} aria-label="User or group">
									<option value="user">User</option>
									<option value="group">Group</option>
								</select>
								<input type="text" bind:value={r.name} list="{listId}-{r.kind}s" placeholder={r.kind === 'user' ? 'User name' : 'Group name'} autocomplete="off" spellcheck="false" />
							</span>
						{/if}
						<select bind:value={r.perm} aria-label="Level">
							{#if r.perm === 'CUSTOM'}<option value="CUSTOM" disabled>{PERM_LABEL.CUSTOM}</option>{/if}
							{#each SHARE_PERMS as p (p)}<option value={p}>{PERM_LABEL[p]}</option>{/each}
						</select>
						<button type="button" class="link" onclick={() => remove(r.id)} aria-label="Remove this entry">Remove</button>
					</div>
				{/each}
				{#if rows.length === 0}<p class="muted small">No entries. Add at least one.</p>{/if}
			</div>
			<div class="adders">
				<button type="button" onclick={() => add('user')} disabled={rows.length >= MAX_ENTRIES}>Add a user…</button>
				<button type="button" onclick={() => add('group')} disabled={rows.length >= MAX_ENTRIES}>Add a group…</button>
				<button type="button" onclick={addEveryone} disabled={rows.length >= MAX_ENTRIES}>Add Everyone</button>
			</div>
			{#if names}
				<datalist id="{listId}-users">{#each names.users as u (u.name)}<option value={u.name} label={u.hint}></option>{/each}</datalist>
				<datalist id="{listId}-groups">{#each names.groups as g (g.name)}<option value={g.name} label={g.hint}></option>{/each}</datalist>
			{/if}
			{#if noAccess}
				<p class="warn small" role="status">With this list nobody could get in: no entry allows anything, or Everyone is refused.</p>
				<label class="check"><input type="checkbox" bind:checked={acceptNoAccess} /> <span>I know nobody could open this share, and I want that.</span></label>
			{/if}
		{/if}

		{#if why && changed}<p class="error small" role="alert">{why}</p>{/if}
		{#if message}<p class="error" role="alert">{message}</p>{/if}
		<div class="buttons">
			<span class="muted small">{loading || loadError ? '' : changed ? 'Changed, not saved yet' : 'Nothing is changed yet.'}</span>
			<span class="spacer"></span>
			<button type="button" onclick={() => dialog?.close()} disabled={busy}>Cancel</button>
			<button type="submit" class="primary" disabled={busy || loading || !!loadError || !!why}>{busy ? 'Working…' : 'Save'}</button>
		</div>
	</form>
</dialog>

<style>
	dialog {
		width: min(640px, calc(100vw - 2rem));
		max-height: calc(100vh - 2rem);
		overflow-x: hidden;
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--panel);
		color: var(--text);
	}
	dialog::backdrop {
		background: #0007;
	}
	.body {
		min-width: 0;
		display: grid;
		gap: 0.8rem;
		padding: 1.25rem;
	}
	h2 {
		margin: 0;
	}
	/* the heading style upper-cases; a share name is case-sensitive */
	h2 .mono {
		text-transform: none;
	}
	.list {
		display: grid;
		gap: 0.5rem;
	}
	.row {
		display: grid;
		grid-template-columns: 6rem minmax(0, 1fr) 9.5rem auto;
		gap: 0.5rem;
		align-items: center;
	}
	.who {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.newwho {
		display: grid;
		grid-template-columns: 6rem minmax(0, 1fr);
		gap: 0.4rem;
		min-width: 0;
	}
	input[type='text'],
	select {
		width: 100%;
		box-sizing: border-box;
		min-width: 0;
	}
	.adders {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	label.check {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
	}
	.buttons {
		display: flex;
		gap: 0.5rem;
		align-items: center;
	}
	.spacer {
		flex: 1;
	}
	.small {
		font-size: 0.8rem;
		margin: 0;
	}
	.mono {
		font-family: var(--mono, monospace);
	}
	.warn {
		color: var(--warn, #b80);
		margin: 0;
	}
	.error {
		color: var(--bad);
		margin: 0;
	}
	button {
		font: inherit;
		padding: 0.45rem 0.9rem;
		border-radius: 6px;
		border: 1px solid var(--border);
		background: var(--panel-2);
		color: var(--text);
		cursor: pointer;
	}
	button.link {
		border: 0;
		background: none;
		padding: 0.2rem 0.3rem;
		color: var(--accent, #4aa3ff);
	}
	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
	@media (max-width: 560px) {
		.row {
			grid-template-columns: 1fr 1fr;
		}
		.who,
		.newwho {
			grid-column: 1 / -1;
		}
	}
</style>
