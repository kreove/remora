<script lang="ts">
	/**
	 * The access options of one SMB share: whether the share is listed only for people it admits (access-based enumeration), and the hosts allowed and denied (Samba's `hosts allow` and `hosts deny`).
	 * One entry per line. The server reads the share again and checks everything; a list that turns every host away needs a tick.
	 */
	import { MAX_HOST_ENTRIES, deniesEveryHost, hostListProblem, hostTokens } from '#lib/smb-share-options.ts';
	import { postJson } from '#lib/write.ts';

	let { share, onclose, ondone }: { share: string; onclose: () => void; ondone: (text: string) => void } = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let purpose = $state('');
	let hostsKnown = $state(false);
	let abe = $state(false);
	let allowText = $state('');
	let denyText = $state('');
	let original = $state({ abe: false, allow: '', deny: '' });
	let busy = $state(false);
	let message = $state<string | null>(null);
	let acceptDenyAll = $state(false);

	$effect(() => {
		dialog?.showModal();
	});

	/** One word per line; TrueNAS keeps a list as separate words, so a line holding "10. EXCEPT 10.9." and three lines are the same list. */
	const lines = (text: string): string[] => hostTokens(text.split('\n'));

	async function load(): Promise<void> {
		try {
			const res = await fetch(`/api/shares/smb-options?name=${encodeURIComponent(share)}`);
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				loadError = data.message ?? 'The share could not be read.';
				return;
			}
			purpose = data.purpose;
			abe = data.accessBasedShareEnumeration;
			hostsKnown = !!data.hosts;
			allowText = (data.hosts?.allow ?? []).join('\n');
			denyText = (data.hosts?.deny ?? []).join('\n');
			original = { abe, allow: allowText, deny: denyText };
		} catch {
			loadError = 'The share could not be read.';
		} finally {
			loading = false;
		}
	}
	void load();

	const allow = $derived(lines(allowText));
	const deny = $derived(lines(denyText));
	const allowChanged = $derived(hostsKnown && lines(allowText).join('\n') !== lines(original.allow).join('\n'));
	const denyChanged = $derived(hostsKnown && lines(denyText).join('\n') !== lines(original.deny).join('\n'));
	const abeChanged = $derived(abe !== original.abe);
	const changed = $derived(!loading && (abeChanged || allowChanged || denyChanged));
	const denyAll = $derived((allowChanged || denyChanged) && deniesEveryHost(allow, deny));
	const allowProblem = $derived(hostsKnown ? hostListProblem(allow) : null);
	const denyProblem = $derived(hostsKnown ? hostListProblem(deny) : null);

	const why = $derived.by(() => {
		if (loading || loadError) return null;
		if (allowProblem) return `Hosts allowed: ${allowProblem}`;
		if (denyProblem) return `Hosts denied: ${denyProblem}`;
		if (!changed) return 'Nothing is changed yet.';
		if (denyAll && !acceptDenyAll) return 'Tick the box that nobody could get in.';
		return null;
	});

	async function go(): Promise<void> {
		if (why) return;
		busy = true;
		message = null;
		const body: Record<string, unknown> = { share, acceptDenyAll };
		if (abeChanged) body.accessBasedShareEnumeration = abe;
		if (allowChanged) body.hostsallow = allow;
		if (denyChanged) body.hostsdeny = deny;
		const r = await postJson('/api/shares/smb-options', body);
		busy = false;
		if (!r.ok) {
			message = r.message;
			return;
		}
		ondone(`The access options of ${share} were changed.`);
	}
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="opt-title">
	<form class="body" onsubmit={(e) => (e.preventDefault(), void go())}>
		<h2 id="opt-title">Access options: <span class="mono">{share}</span></h2>

		{#if loading}
			<p class="muted">Reading the share…</p>
		{:else if loadError}
			<p class="error" role="alert">{loadError}</p>
		{:else}
			<label class="check">
				<input type="checkbox" bind:checked={abe} />
				<span>
					<strong>Only list this share for people who may open it</strong>
					<span class="muted small block">Access-based enumeration: the share shows up in a client's list of shares only if the share permissions (the Permissions button) admit that person.</span>
				</span>
			</label>

			<div class="field">
				<label for="opt-allow"><strong>Hosts allowed</strong> <span class="muted small">(optional, one per line)</span></label>
				<textarea id="opt-allow" bind:value={allowText} rows={Math.min(8, Math.max(3, allow.length + 1))} disabled={!hostsKnown} spellcheck="false" autocomplete="off" placeholder="10.2.1.0/24"></textarea>
				{#if allowProblem}<p class="error small">{allowProblem}</p>{/if}
			</div>
			<div class="field">
				<label for="opt-deny"><strong>Hosts denied</strong> <span class="muted small">(optional, one per line)</span></label>
				<textarea id="opt-deny" bind:value={denyText} rows={Math.min(8, Math.max(3, deny.length + 1))} disabled={!hostsKnown} spellcheck="false" autocomplete="off" placeholder="10.2.9.0/24"></textarea>
				{#if denyProblem}<p class="error small">{denyProblem}</p>{/if}
			</div>
			{#if hostsKnown}
				<p class="muted small">
					An entry is an IP address (<span class="mono">10.2.1.5</span>), a network (<span class="mono">10.2.1.0/24</span> or <span class="mono">10.2.1.0/255.255.255.0</span>), the start of an address
					(<span class="mono">10.2.1.</span>), <span class="mono">ALL</span> or <span class="mono">LOCAL</span>, and a list may hold one <span class="mono">EXCEPT</span> line: the entries above it are the list, those below it are left out of it (<span class="mono">10.2.</span>, <span class="mono">EXCEPT</span>, <span class="mono">10.2.9.</span>). Host names are not looked up by the server, so they would never match. At most {MAX_HOST_ENTRIES} entries. A host on both lists is allowed.
					New connections follow the lists; a connection that is already open may keep what it had until it reconnects.
				</p>
			{:else}
				<p class="warn small" role="status">
					This share has the purpose {purpose || 'unknown'}, or its host lists could not be read, so Remora leaves them alone. Change them in TrueNAS.
				</p>
			{/if}
			{#if denyAll}
				<p class="warn small" role="status">With these lists every host is turned away: everything is denied and nothing is allowed.</p>
				<label class="check"><input type="checkbox" bind:checked={acceptDenyAll} /> <span>I know nobody could open this share, and I want that.</span></label>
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
		width: min(600px, calc(100vw - 2rem));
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
	.field {
		display: grid;
		gap: 0.3rem;
	}
	textarea {
		width: 100%;
		box-sizing: border-box;
		min-width: 0;
		font-family: var(--mono, monospace);
		font-size: 0.85rem;
		resize: vertical;
	}
	label.check {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
	}
	.block {
		display: block;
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
	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
</style>
