<script lang="ts">
	/**
	 * Joins or leaves an Active Directory domain. The domain administrator's login is typed for this one request, sent once and cleared; Remora never keeps it.
	 * The server checks everything again against a fresh read.
	 */
	import { accountProblem, domainProblem, hostnameProblem, type DirectoryInfo } from '#lib/directory.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		mode: 'join' | 'leave';
		info: DirectoryInfo;
		suggestedHostname: string | null;
		onclose: () => void;
		/** Called with a line saying what was done. */
		ondone: (text: string) => void;
	}
	let { mode, info, suggestedHostname, onclose, ondone }: Props = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	// svelte-ignore state_referenced_locally
	let domain = $state(info.domain ?? '');
	// svelte-ignore state_referenced_locally
	let hostname = $state(suggestedHostname ?? '');
	let username = $state('');
	let password = $state('');
	let typed = $state('');
	let accept = $state(false);
	let busy = $state(false);
	let message = $state<string | null>(null);

	$effect(() => {
		dialog?.showModal();
	});

	const target = $derived(mode === 'join' ? domain.trim().toLowerCase() : (info.domain ?? ''));
	const why = $derived.by((): string | null => {
		if (mode === 'join') {
			const bad = domainProblem(domain.trim().toLowerCase()) ?? hostnameProblem(hostname.trim());
			if (bad) return bad;
		}
		const login = accountProblem(username.trim(), password);
		if (login) return login;
		if (typed.trim().toLowerCase() !== target.toLowerCase()) return `Type the domain name (${target}) to confirm.`;
		if (!accept) return 'Tick the box above.';
		return null;
	});

	async function go(): Promise<void> {
		if (why || busy) return;
		busy = true;
		message = null;
		const credential = { username: username.trim(), password };
		const body = mode === 'join' ? { action: 'directory-join', domain: domain.trim().toLowerCase(), hostname: hostname.trim(), confirm: typed.trim(), accept, credential } : { action: 'directory-leave', confirm: typed.trim(), accept, credential };
		const r = await postJson('/api/directory', body);
		password = '';
		busy = false;
		if (r.ok) ondone(mode === 'join' ? `Joined ${target}.` : `Left ${target}.`);
		else message = r.message;
	}
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="dir-title">
	<form class="body" onsubmit={(e) => (e.preventDefault(), void go())}>
		{#if mode === 'join'}
			<h2 id="dir-title">Join an Active Directory domain</h2>
			<p class="small">
				TrueNAS registers itself in the domain: <strong>it creates a computer account for this server and DNS records for it in the domain</strong>. Before you start, this server's name servers must be able to find the domain, and its clock must be within five minutes of the domain controllers' (Kerberos refuses otherwise).
			</p>
			<label>
				Domain name
				<input type="text" bind:value={domain} placeholder="ad.example.com" autocomplete="off" spellcheck="false" />
			</label>
			<label>
				The server's name in the domain (at most 15 characters)
				<input type="text" bind:value={hostname} autocomplete="off" spellcheck="false" />
			</label>
		{:else}
			<h2 id="dir-title">Leave {info.domain}</h2>
			<p class="small">
				TrueNAS removes its computer account from the domain and resets its directory settings. <strong>Users and groups from the directory stop working on this server</strong>: shares and folders that give them access are no longer open to them until the server joins again. Nothing is deleted from the datasets.
			</p>
		{/if}
		<p class="small">The domain administrator's login is used for this one request. Remora does not keep it, log it or show it again.</p>
		<label>
			Administrator user name
			<input type="text" bind:value={username} placeholder="Administrator" autocomplete="off" spellcheck="false" />
		</label>
		<label>
			Administrator password
			<input type="password" bind:value={password} autocomplete="off" />
		</label>
		<label>
			Type the domain name, <strong>{target || '…'}</strong>, to confirm
			<input type="text" bind:value={typed} autocomplete="off" spellcheck="false" />
		</label>
		<label class="check">
			<input type="checkbox" bind:checked={accept} />
			<span>{mode === 'join' ? 'I accept that this creates a computer account and DNS records in the domain.' : 'I accept that directory users lose access to this server.'}</span>
		</label>
		{#if message}<p class="error" role="alert">{message}</p>{:else if why && (username || password || typed)}<p class="muted small">{why}</p>{/if}
		<div class="buttons">
			<span class="spacer"></span>
			<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
			<button type="submit" class={mode === 'leave' ? 'danger' : ''} disabled={!!why || busy}>{busy ? (mode === 'join' ? 'Joining… (this can take a minute)' : 'Leaving…') : mode === 'join' ? 'Join the domain' : 'Leave the domain'}</button>
		</div>
	</form>
</dialog>

<style>
	dialog {
		width: min(520px, calc(100vw - 2rem));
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
		display: grid;
		gap: 0.8rem;
		padding: 1.25rem;
	}
	h2,
	p {
		margin: 0;
	}
	label {
		display: grid;
		gap: 0.25rem;
		font-size: 0.88rem;
	}
	label.check {
		display: flex;
		gap: 0.5rem;
		align-items: flex-start;
	}
	input[type='text'],
	input[type='password'] {
		font: inherit;
		padding: 0.4rem 0.5rem;
		border-radius: 6px;
		border: 1px solid var(--border);
		background: var(--panel-2);
		color: var(--text);
	}
	.small {
		font-size: 0.88rem;
	}
	.error {
		color: var(--bad);
	}
	.buttons {
		display: flex;
		gap: 0.5rem;
		align-items: center;
	}
	.spacer {
		flex: 1;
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
	.danger {
		background: var(--bad, #c0392b);
		border-color: var(--bad, #c0392b);
		color: #fff;
	}
</style>
