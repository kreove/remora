<script lang="ts">
	import type { AclNames } from '#lib/accounts.ts';
	import {
		NFS4_FLAGS,
		NFS4_FLAG_LABELS,
		NFS4_PERMS,
		NFS4_PERM_LABELS,
		NFS4_PRESETS,
		NFS4_TAGS,
		NFS4_TAG_LABELS,
		POSIX_TAG_LABELS,
		permsLabel,
		type AclDoc,
		type Nfs4Ace,
		type PosixAce
	} from '#lib/acl.ts';
	import { waitForJob } from '#lib/job-wait.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		/** The item's path in the files root. */
		path: string;
		isDir: boolean;
		/** Called after a change went through, so the listing is read again. */
		onchanged: () => void;
	}
	let { path, isDir, onchanged }: Props = $props();

	const live = getLive();
	/** Makes the ids of this editor's lists unique on the page. */
	const listId = $props.id();

	/** Users and groups to pick from; without them the fields are plain text, as before. */
	let names = $state<AclNames | null>(null);
	async function loadNames() {
		if (names) return;
		try {
			const res = await fetch('/api/accounts/names');
			if (res.ok) names = (await res.json()) as AclNames;
		} catch {
			// typing a name or id still works
		}
	}

	type Loaded = AclDoc & { blocked?: string | null; type?: string };

	let shown = $state(false);
	let loading = $state(false);
	let loadError = $state<string | null>(null);
	let doc = $state<Loaded | null>(null);
	/** Why there is no ACL to show (a pool, a shortcut ...), when TrueNAS was not even asked. */
	let notice = $state<string | null>(null);
	/** What is being edited: a copy of the entries (and, for NFSv4, the two ACL flags). */
	let entries = $state<(Nfs4Ace | PosixAce)[]>([]);
	let aclFlags = $state({ autoinherit: false, protected: false });
	let open = $state<number | null>(null);
	let recursive = $state(false);
	let confirming = $state(false);
	let busy = $state(false);
	let message = $state<{ tone: 'ok' | 'bad'; text: string } | null>(null);

	const canWrite = $derived(live.connection.writes.enabled);
	const blockedBy = $derived(doc?.blocked ?? (canWrite ? null : (live.connection.writes.reason ?? 'Changes are off.')));
	const isNfs4 = $derived(doc?.acltype === 'NFS4');
	const snapshot = (e: unknown, f: unknown) => JSON.stringify([e, f]);
	let original = $state('');
	const dirty = $derived(snapshot(entries, aclFlags) !== original);

	function fill(d: Loaded) {
		doc = d;
		if (d.acltype === 'NFS4') {
			entries = structuredClone($state.snapshot(d.entries));
			aclFlags = { ...d.flags };
		} else if (d.acltype === 'POSIX1E') {
			entries = structuredClone($state.snapshot(d.entries));
			aclFlags = { autoinherit: false, protected: false };
		} else {
			entries = [];
		}
		original = snapshot(entries, aclFlags);
		open = null;
	}

	async function load() {
		loading = true;
		loadError = null;
		try {
			const res = await fetch(`/api/files/acl?path=${encodeURIComponent(path)}`);
			const body = await res.json().catch(() => null);
			if (!res.ok) throw new Error(body?.message ?? `HTTP ${res.status}`);
			if (body?.acltype) {
				notice = null;
				fill(body as Loaded);
			} else {
				doc = null;
				notice = body?.blocked ?? 'There is no ACL to show for this item.';
			}
		} catch (err) {
			loadError = (err as Error).message;
		} finally {
			loading = false;
		}
	}

	function show() {
		shown = true;
		void load();
		void loadNames();
	}

	const nfs = (i: number) => entries[i] as Nfs4Ace;
	const posix = (i: number) => entries[i] as PosixAce;
	const named = (e: { tag: string }) => e.tag === 'USER' || e.tag === 'GROUP';

	function whoText(e: { id: number | null; who: string | null }): string {
		return e.who ?? (e.id !== null ? String(e.id) : '');
	}
	function setWho(e: { id: number | null; who: string | null }, text: string) {
		e.who = text;
		// A name that was typed is looked up by TrueNAS; the old id no longer applies.
		e.id = null;
	}

	function move(i: number, by: -1 | 1) {
		message = null;
		const j = i + by;
		if (j < 0 || j >= entries.length) return;
		const next = [...entries];
		[next[i], next[j]] = [next[j]!, next[i]!];
		entries = next;
		if (open === i) open = j;
		else if (open === j) open = i;
	}
	function remove(i: number) {
		message = null;
		entries = entries.filter((_, n) => n !== i);
		open = null;
	}

	function addNfs4() {
		message = null;
		const read = NFS4_PRESETS[2]!.perms;
		const flags = { FILE_INHERIT: isDir, DIRECTORY_INHERIT: isDir, NO_PROPAGATE_INHERIT: false, INHERIT_ONLY: false, INHERITED: false };
		entries = [...entries, { tag: 'USER', type: 'ALLOW', id: null, who: '', perms: { ...read }, flags }];
		open = entries.length - 1;
	}

	function addPosix() {
		message = null;
		const list = [...entries] as PosixAce[];
		list.push({ tag: 'USER', id: null, who: '', perms: { READ: true, WRITE: false, EXECUTE: false }, default: false });
		// A named entry needs a mask; add one that lets everything through, which the entries then narrow.
		if (!list.some((e) => e.tag === 'MASK' && !e.default)) list.push({ tag: 'MASK', id: null, who: null, perms: { READ: true, WRITE: true, EXECUTE: true }, default: false });
		entries = list;
	}

	/** A folder's default entries: a copy of its own, which new items inside start from. */
	function addDefaults() {
		message = null;
		const base = (entries as PosixAce[]).filter((e) => !e.default).map((e) => ({ ...e, perms: { ...e.perms }, default: true }));
		entries = [...entries, ...base];
	}
	const hasDefaults = $derived(!isNfs4 && (entries as PosixAce[]).some((e) => e.default));
	/** TrueNAS applies a POSIX ACL to everything inside only when it has default entries. */
	const needsDefaults = $derived(recursive && isDir && !isNfs4 && !hasDefaults);

	function applyPreset(e: Nfs4Ace, name: string) {
		const preset = NFS4_PRESETS.find((p) => p.name === name);
		if (preset) e.perms = { ...preset.perms };
	}

	async function apply() {
		confirming = false;
		if (!doc) return;
		busy = true;
		message = null;
		const body = {
			path,
			acltype: doc.acltype,
			entries: $state.snapshot(entries),
			...(isNfs4 ? { flags: $state.snapshot(aclFlags) } : {}),
			...(recursive && isDir ? { recursive: true } : {})
		};
		const r = await postJson<{ jobId: number | null }>('/api/files/acl', body);
		if (!r.ok) {
			busy = false;
			message = { tone: 'bad', text: r.message };
			return;
		}
		const done = r.data.jobId === null ? { ok: true, text: 'Changed.' } : await waitForJob(r.data.jobId, () => live.jobs);
		busy = false;
		message = { tone: done.ok ? 'ok' : 'bad', text: done.text };
		// A failed change leaves what was typed in place, so it can be fixed and tried again.
		if (!done.ok) return;
		recursive = false;
		await load();
		onchanged();
	}

	function submit(e: SubmitEvent) {
		e.preventDefault();
		if (!dirty || busy || blockedBy || needsDefaults) return;
		if (recursive && isDir) confirming = true;
		else void apply();
	}
</script>

<section class="acl" aria-label="Access control list">
	<h3>Access control list</h3>
	{#if !shown}
		<p class="muted small">Who may do what with this item, beyond its plain permissions. Read from TrueNAS when you open it.</p>
		<div class="buttons"><button type="button" onclick={show}>Show ACL</button></div>
	{:else if loading && !doc}
		<p class="muted">Loading…</p>
	{:else if loadError}
		<p class="bad">{loadError}</p>
	{:else if doc && doc.acltype === 'DISABLED'}
		<p class="muted">{doc.blocked ?? 'ACLs are turned off on this dataset.'}</p>
	{:else if notice}
		<p class="muted">{notice}</p>
	{:else if doc}
		<form onsubmit={submit} oninput={() => (message = null)}>
			<p class="muted small">
				{#if isNfs4}
					NFSv4 ACL{doc.trivial ? ' (equal to plain permissions)' : ''}. Entries are checked from top to bottom: put a deny above the allow it should win over.
				{:else}
					POSIX ACL{doc.trivial ? ' (equal to plain permissions)' : ''}. The mask limits what named users and groups can have.
				{/if}
			</p>

			<ol class="aces">
				{#each entries as _e, i (i)}
					{#if isNfs4}
						{@const e = nfs(i)}
						<li class="ace" class:deny={e.type === 'DENY'}>
							<div class="line">
								<span class="move">
									<button type="button" class="icon" aria-label="Move up" title="Move up" disabled={i === 0 || !!blockedBy || busy} onclick={() => move(i, -1)}>▲</button>
									<button type="button" class="icon" aria-label="Move down" title="Move down" disabled={i === entries.length - 1 || !!blockedBy || busy} onclick={() => move(i, 1)}>▼</button>
								</span>
								<select bind:value={e.type} disabled={!!blockedBy || busy} aria-label="Allow or deny">
									<option value="ALLOW">Allow</option>
									<option value="DENY">Deny</option>
								</select>
								<select bind:value={e.tag} disabled={!!blockedBy || busy} aria-label="Who">
									{#each NFS4_TAGS as t (t)}<option value={t}>{NFS4_TAG_LABELS[t]}</option>{/each}
								</select>
								{#if named(e)}
									<input type="text" class="who" value={whoText(e)} oninput={(ev) => setWho(e, ev.currentTarget.value)} list="{listId}-{e.tag === 'GROUP' ? 'groups' : 'users'}" placeholder={e.tag === 'GROUP' ? 'pick or type a group' : 'pick or type a user'} spellcheck="false" autocomplete="off" disabled={!!blockedBy || busy} aria-label="User or group" />
								{:else if e.who}
									<span class="muted who" title="The current owner or group">{e.who}</span>
								{:else}
									<span class="who"></span>
								{/if}
								<select value={permsLabel(e.perms)} onchange={(ev) => applyPreset(e, ev.currentTarget.value)} disabled={!!blockedBy || busy} aria-label="Permission level">
									{#each NFS4_PRESETS as p (p.name)}<option value={p.name}>{p.name}</option>{/each}
									{#if permsLabel(e.perms) === 'Custom'}<option value="Custom" disabled>Custom</option>{/if}
									{#if permsLabel(e.perms) === 'None'}<option value="None" disabled>None</option>{/if}
								</select>
								<button type="button" class="icon text" aria-expanded={open === i} onclick={() => (open = open === i ? null : i)}>Details</button>
								<button type="button" class="icon bad" aria-label="Remove entry" title="Remove entry" disabled={!!blockedBy || busy || entries.length === 1} onclick={() => remove(i)}>✕</button>
							</div>
							{#if open === i}
								<div class="details">
									<fieldset>
										<legend>Permissions</legend>
										{#each NFS4_PERMS as p (p)}
											<label><input type="checkbox" bind:checked={e.perms[p]} disabled={!!blockedBy || busy} /> {NFS4_PERM_LABELS[p]}</label>
										{/each}
									</fieldset>
									<fieldset>
										<legend>Inheritance</legend>
										{#each NFS4_FLAGS as f (f)}
											<label><input type="checkbox" bind:checked={e.flags[f]} disabled={!!blockedBy || busy || f === 'INHERITED' || !isDir} /> {NFS4_FLAG_LABELS[f]}</label>
										{/each}
										{#if !isDir}<p class="muted small">Only folders can hand permissions down.</p>{/if}
									</fieldset>
								</div>
							{/if}
						</li>
					{:else}
						{@const e = posix(i)}
						<li class="ace">
							<div class="line">
								{#if named(e)}
									<select bind:value={e.tag} disabled={!!blockedBy || busy} aria-label="User or group">
										<option value="USER">{POSIX_TAG_LABELS.USER}</option>
										<option value="GROUP">{POSIX_TAG_LABELS.GROUP}</option>
									</select>
									<input type="text" class="who" value={whoText(e)} oninput={(ev) => setWho(e, ev.currentTarget.value)} list="{listId}-{e.tag === 'GROUP' ? 'groups' : 'users'}" placeholder={e.tag === 'GROUP' ? 'pick or type a group' : 'pick or type a user'} spellcheck="false" autocomplete="off" disabled={!!blockedBy || busy} aria-label="User or group" />
								{:else}
									<span class="tag">{POSIX_TAG_LABELS[e.tag]}</span>
								{/if}
								{#if e.default}<span class="badge info" title="New items inside this folder start with this">default</span>{/if}
								<span class="rwx">
									<label><input type="checkbox" bind:checked={e.perms.READ} disabled={!!blockedBy || busy} /> r</label>
									<label><input type="checkbox" bind:checked={e.perms.WRITE} disabled={!!blockedBy || busy} /> w</label>
									<label><input type="checkbox" bind:checked={e.perms.EXECUTE} disabled={!!blockedBy || busy} /> x</label>
								</span>
								<button type="button" class="icon bad" aria-label="Remove entry" title="Remove entry" disabled={!!blockedBy || busy || !(named(e) || e.tag === 'MASK')} onclick={() => remove(i)}>✕</button>
							</div>
						</li>
					{/if}
				{/each}
			</ol>

			<div class="adders">
				{#if isNfs4}
					<button type="button" disabled={!!blockedBy || busy || entries.length >= 100} onclick={addNfs4}>Add entry</button>
				{:else}
					<button type="button" disabled={!!blockedBy || busy} onclick={addPosix}>Add user or group</button>
					{#if isDir && !hasDefaults}
						<button type="button" disabled={!!blockedBy || busy} onclick={addDefaults} title="Copy this folder's entries as the defaults for new items inside it">Add default entries</button>
					{/if}
				{/if}
			</div>

			{#if isNfs4}
				<div class="flags">
					<label><input type="checkbox" bind:checked={aclFlags.protected} disabled={!!blockedBy || busy} /> Protected (do not take changes from the parent folder)</label>
					<label><input type="checkbox" bind:checked={aclFlags.autoinherit} disabled={!!blockedBy || busy} /> Inherit changes from the parent automatically</label>
				</div>
			{/if}

			{#if isDir}
				<label class="check"><input type="checkbox" bind:checked={recursive} disabled={!!blockedBy || busy} /> Apply to everything inside (this dataset only)</label>
			{/if}
			{#if needsDefaults}<p class="muted note">To apply a POSIX ACL to everything inside, it needs default entries (what the items inside get). Use "Add default entries".</p>{/if}
			{#if blockedBy}<p class="muted note">{blockedBy}</p>{/if}
			{#if message}<p class={message.tone === 'ok' ? 'ok' : 'bad'} role="status">{message.text}</p>{/if}

			{#if confirming}
				<div class="confirm" role="alert">
					<p>Replace the ACL of <strong>everything inside</strong> this folder (within this dataset) with this one? Every file and folder gets exactly this list. That can't be undone, and a wrong ACL can lock people out of their files.</p>
					<div class="buttons">
						<button type="button" onclick={() => (confirming = false)}>Cancel</button>
						<button type="button" class="solid" onclick={() => void apply()}>Replace all</button>
					</div>
				</div>
			{:else}
				<div class="buttons">
					<button type="button" onclick={() => fill(doc as Loaded)} disabled={!dirty || busy}>Reset</button>
					<button type="submit" class="primary" disabled={!dirty || busy || !!blockedBy || needsDefaults}>{busy ? 'Working…' : 'Apply ACL'}</button>
				</div>
			{/if}
		</form>
		{#if names}
			<!-- Picked from here or typed; TrueNAS looks a typed name up either way. -->
			<datalist id="{listId}-users">{#each names.users as u (u.name)}<option value={u.name} label={u.hint}></option>{/each}</datalist>
			<datalist id="{listId}-groups">{#each names.groups as g (g.name)}<option value={g.name} label={g.hint}></option>{/each}</datalist>
		{/if}
	{/if}
</section>

<style>
	.acl {
		display: grid;
		gap: 0.6rem;
		padding-top: 0.8rem;
		border-top: 1px solid var(--border);
	}
	h3 {
		margin: 0;
		font-size: 0.85rem;
		text-transform: none;
		letter-spacing: 0;
		color: var(--text);
	}
	form {
		display: grid;
		gap: 0.7rem;
	}
	p {
		margin: 0;
		font-size: 0.82rem;
		overflow-wrap: anywhere;
	}
	.small {
		font-size: 0.78rem;
	}
	.aces {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.4rem;
	}
	.ace {
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.4rem 0.5rem;
		display: grid;
		gap: 0.5rem;
	}
	.ace.deny {
		border-color: color-mix(in srgb, var(--bad) 45%, var(--border));
		background: color-mix(in srgb, var(--bad) 6%, transparent);
	}
	.line {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem;
	}
	.move {
		display: inline-flex;
		flex-direction: column;
		gap: 1px;
	}
	.who {
		flex: 1 1 8rem;
		min-width: 6rem;
	}
	.tag {
		flex: 1 1 8rem;
		font-weight: 600;
		font-size: 0.85rem;
	}
	.rwx {
		display: inline-flex;
		gap: 0.6rem;
		margin-left: auto;
	}
	.details {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.8rem;
		padding-top: 0.4rem;
		border-top: 1px dashed var(--border);
	}
	fieldset {
		margin: 0;
		padding: 0;
		border: 0;
		display: grid;
		gap: 0.25rem;
		align-content: start;
		min-width: 0;
	}
	legend {
		font-size: 0.75rem;
		font-weight: 700;
		color: var(--muted);
		padding: 0 0 0.25rem;
	}
	label {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		font-size: 0.8rem;
	}
	.check,
	.flags label {
		font-weight: 400;
	}
	.flags {
		display: grid;
		gap: 0.3rem;
	}
	input[type='text'],
	select {
		font: inherit;
		font-size: 0.82rem;
		color: inherit;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.25rem 0.4rem;
		min-width: 0;
	}
	.adders,
	.buttons {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
	}
	.buttons {
		justify-content: flex-end;
	}
	button {
		font: inherit;
		font-size: 0.85rem;
		padding: 0.35rem 0.9rem;
		border-radius: 6px;
		border: 1px solid var(--border);
		background: var(--panel-2);
		color: var(--text);
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	button.icon {
		padding: 0.05rem 0.4rem;
		font-size: 0.7rem;
		line-height: 1.3;
	}
	button.icon.text {
		font-size: 0.78rem;
		padding: 0.2rem 0.55rem;
	}
	button.icon.bad {
		color: var(--bad);
	}
	.primary {
		background: var(--accent);
		border-color: var(--accent);
		color: #fff;
	}
	.solid {
		background: var(--bad);
		border-color: var(--bad);
		color: #fff;
	}
	.ok {
		color: var(--ok, #2f9e6b);
	}
	.bad {
		color: var(--bad);
	}
	.confirm {
		display: grid;
		gap: 0.5rem;
		padding: 0.7rem;
		border-radius: 6px;
		border: 1px solid color-mix(in srgb, var(--bad) 40%, transparent);
		background: color-mix(in srgb, var(--bad) 8%, transparent);
	}
	@media (max-width: 560px) {
		.details {
			grid-template-columns: 1fr;
		}
	}
</style>
