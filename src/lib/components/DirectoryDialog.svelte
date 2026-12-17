<script lang="ts">
	/**
	 * Joins or leaves an Active Directory domain. The domain administrator's login is typed for this one request, sent once and cleared; Remora never keeps it.
	 * The server checks everything again against a fresh read.
	 */
	import { accountProblem, domainProblem, hostnameProblem, ouPathProblem, type DirectoryInfo, type OrganizationalUnit } from '#lib/directory.ts';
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

	// Where the computer account goes (join only). Empty = TrueNAS's default place. The list comes from a domain controller, in two steps: its certificate (no login), then the OUs (with the login).
	let ou = $state('');
	interface ControllerCert {
		host: string;
		port: number;
		fingerprint256: string;
		subject: string;
		issuer: string;
		validFrom: string;
		validTo: string;
	}
	let cert = $state<ControllerCert | null>(null);
	let certOk = $state(false);
	let units = $state<OrganizationalUnit[] | null>(null);
	let truncated = $state(false);
	let lookupBusy = $state(false);
	let lookupMessage = $state<string | null>(null);

	// A different domain means a different controller: forget what was found.
	$effect(() => {
		void domain;
		cert = null;
		certOk = false;
		units = null;
		lookupMessage = null;
	});

	async function findController(): Promise<void> {
		if (lookupBusy || domainProblem(domain.trim().toLowerCase())) return;
		lookupBusy = true;
		lookupMessage = null;
		const r = await postJson<ControllerCert>('/api/directory/ous', { action: 'certificate', domain: domain.trim().toLowerCase() });
		lookupBusy = false;
		if (r.ok) {
			cert = r.data;
			certOk = false;
		} else lookupMessage = r.message;
	}

	async function readUnits(): Promise<void> {
		if (lookupBusy || !cert || !certOk || accountProblem(username.trim(), password)) return;
		lookupBusy = true;
		lookupMessage = null;
		const r = await postJson<{ units: OrganizationalUnit[]; truncated: boolean }>('/api/directory/ous', {
			action: 'list',
			domain: domain.trim().toLowerCase(),
			host: cert.host,
			fingerprint256: cert.fingerprint256,
			credential: { username: username.trim(), password }
		});
		lookupBusy = false;
		if (r.ok) {
			units = r.data.units;
			truncated = r.data.truncated;
			if (!units.length) lookupMessage = 'The domain has no organizational units this form can use.';
		} else lookupMessage = r.message;
	}

	$effect(() => {
		dialog?.showModal();
	});

	const target = $derived(mode === 'join' ? domain.trim().toLowerCase() : (info.domain ?? ''));
	const why = $derived.by((): string | null => {
		if (mode === 'join') {
			const bad = domainProblem(domain.trim().toLowerCase()) ?? hostnameProblem(hostname.trim()) ?? ouPathProblem(ou.trim());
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
		const body = mode === 'join' ? { action: 'directory-join', domain: domain.trim().toLowerCase(), hostname: hostname.trim(), ou: ou.trim(), confirm: typed.trim(), accept, credential } : { action: 'directory-leave', confirm: typed.trim(), accept, credential };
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
			<fieldset class="ou">
				<legend>Organizational unit (optional)</legend>
				<p class="small muted">Where the computer account is created. Leave it empty for TrueNAS's default place. Pick from the domain's own list (needs the administrator login below) or type a path such as <code>Servers/Storage</code>.</p>
				{#if units?.length}
					<select aria-label="Organizational units found" value={units.some((u) => u.path === ou.trim()) ? ou.trim() : ''} onchange={(e) => (ou = e.currentTarget.value)}>
						<option value="">Default place (not in an OU)</option>
						{#each units as u (u.path)}<option value={u.path}>{'\u2003'.repeat(u.depth)}{u.name}</option>{/each}
					</select>
					{#if truncated}<p class="small muted">The domain controller stopped at its size limit, so this list is not complete. Type the path of any OU that is missing.</p>{/if}
				{/if}
				<input type="text" bind:value={ou} placeholder="Servers/Storage" aria-label="Organizational unit path" autocomplete="off" spellcheck="false" />
				{#if !cert}
					<div class="row"><button type="button" onclick={findController} disabled={lookupBusy || !!domainProblem(domain.trim().toLowerCase())}>{lookupBusy ? 'Looking…' : 'Look up the OUs of the domain…'}</button></div>
				{:else if !units}
					<div class="cert">
						<p class="small"><strong>Check this is your domain controller.</strong> Remora will connect to <strong>{cert.host}</strong> on port {cert.port} (LDAPS) and send the administrator login only to the certificate below.</p>
						<dl>
							<dt>Subject</dt><dd>{cert.subject}</dd>
							<dt>Issued by</dt><dd>{cert.issuer}</dd>
							<dt>Valid</dt><dd>{cert.validFrom} to {cert.validTo}</dd>
							<dt>SHA-256</dt><dd class="mono">{cert.fingerprint256}</dd>
						</dl>
						<label class="check"><input type="checkbox" bind:checked={certOk} /><span>This is my domain controller's certificate.</span></label>
						<div class="row">
							<button type="button" onclick={readUnits} disabled={lookupBusy || !certOk || !!accountProblem(username.trim(), password)}>{lookupBusy ? 'Reading…' : 'Read the OUs with the login below'}</button>
							<button type="button" onclick={() => ((cert = null), (certOk = false))} disabled={lookupBusy}>Look again</button>
						</div>
					</div>
				{/if}
				{#if lookupMessage}<p class="error" role="alert">{lookupMessage}</p>{/if}
			</fieldset>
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
			<span>Type the domain name, <strong>{target || '…'}</strong>, to confirm</span>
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
	fieldset.ou {
		display: grid;
		gap: 0.5rem;
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 0.7rem 0.8rem;
		margin: 0;
	}
	fieldset.ou legend {
		font-size: 0.88rem;
		padding: 0 0.3rem;
	}
	fieldset.ou select {
		font: inherit;
		padding: 0.4rem 0.5rem;
		border-radius: 6px;
		border: 1px solid var(--border);
		background: var(--panel-2);
		color: var(--text);
	}
	.cert {
		display: grid;
		gap: 0.5rem;
		padding: 0.6rem;
		border-radius: 6px;
		background: var(--panel-2);
	}
	.cert dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.15rem 0.7rem;
		margin: 0;
		font-size: 0.82rem;
	}
	.cert dt {
		color: var(--muted, #888);
	}
	.cert dd {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.mono {
		font-family: ui-monospace, monospace;
		font-size: 0.78rem;
	}
	.row {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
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
