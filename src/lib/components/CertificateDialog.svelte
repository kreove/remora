<script lang="ts">
	import { certNameProblem, domainsProblem, isStagingDirectory, parseDomains, trustAfterSwitch, type CertChoices } from '#lib/cert-switch.ts';
	import type { CertificateRow } from '#lib/network.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		/** Null: get a new certificate. A certificate: make it the web interface's. */
		use: CertificateRow | null;
		choices: CertChoices;
		taken: string[];
		/** The certificate the web interface presents now, to say what it is replaced. */
		current: string | null;
		onclose: (changed: boolean) => void;
	}

	let { use, choices, taken, current, onclose }: Props = $props();

	// svelte-ignore state_referenced_locally
	const issuing = use === null;

	let dialog: HTMLDialogElement | undefined = $state();
	let busy = $state(false);
	let message = $state<string | null>(null);
	let done = $state<string | null>(null);

	// Get a certificate
	// svelte-ignore state_referenced_locally
	let namesText = $state(choices.hostIsName ? choices.host : '');
	// svelte-ignore state_referenced_locally
	let certName = $state(choices.suggestedName);
	// svelte-ignore state_referenced_locally
	let authenticator = $state(choices.authenticators.length === 1 ? String(choices.authenticators[0]!.id) : '');
	// svelte-ignore state_referenced_locally
	let directory = $state(choices.directories.find((d) => !d.staging)?.uri ?? choices.directories[0]?.uri ?? '');
	let terms = $state(false);

	// Use a certificate
	let typed = $state('');

	const domains = $derived(parseDomains(namesText));
	const staging = $derived(isStagingDirectory(directory));
	const issueProblem = $derived.by(() => {
		const d = domainsProblem(domains);
		if (d) return d;
		const n = certNameProblem(certName.trim(), taken);
		if (n) return n;
		if (taken.includes(`${certName.trim()}-request`)) return `There is already a certificate named ${certName.trim()}-request.`;
		if (!authenticator) return choices.authenticators.length ? 'Pick the DNS authenticator.' : 'There is no DNS authenticator in TrueNAS yet.';
		if (!directory) return 'Pick the ACME service.';
		if (!terms) return "Accept the ACME service's terms.";
		return null;
	});
	const trust = $derived(use ? trustAfterSwitch(use) : null);

	async function issue(e: SubmitEvent) {
		e.preventDefault();
		if (issueProblem) return;
		busy = true;
		message = null;
		const r = await postJson('/api/certificates', { action: 'cert-issue', name: certName.trim(), domains, authenticator: Number(authenticator), directory, acceptTerms: true });
		busy = false;
		if (!r.ok) {
			message = r.message;
			return;
		}
		done = `The certificate ${certName.trim()} was made. TrueNAS renews it by itself before it ends. It is not in use yet: choose "Use for the web interface…" on it.`;
	}

	async function switchTo() {
		if (!use) return;
		busy = true;
		message = null;
		const r = await postJson<{ trust: 'chain' | 'pin' }>('/api/certificates', { action: 'cert-use', id: use.id, confirm: typed });
		busy = false;
		if (!r.ok) {
			message = r.message;
			return;
		}
		done = `The web interface now uses ${use.name}, and Remora is connected with it.`;
	}

	$effect(() => {
		dialog?.showModal();
	});

	// svelte-ignore state_referenced_locally
	const title = issuing ? 'Get a certificate' : `Use ${use!.name} for the web interface`;
</script>

<dialog bind:this={dialog} oncancel={(e) => (busy ? e.preventDefault() : onclose(done !== null))} aria-labelledby="cert-title">
	<div class="body">
		<h2 id="cert-title">{title}</h2>

		{#if done}
			<p class="ok-text" role="status">{done}</p>
			<div class="buttons"><span class="spacer"></span><button type="button" class="primary" onclick={() => onclose(true)}>Close</button></div>
		{:else if issuing}
			<form onsubmit={issue}>
				<p class="muted small">
					Asks Let's Encrypt for a certificate and proves the name through a DNS record that TrueNAS makes with a DNS authenticator you set up there. TrueNAS then renews the certificate by itself before it ends, so this is a one-time job. Remora never sees the DNS provider's login.
				</p>
				<label>
					Names on the certificate <span class="muted">(one per line, at most 5)</span>
					<textarea bind:value={namesText} rows="2" spellcheck="false" autocomplete="off"></textarea>
				</label>
				{#if !choices.hostIsName}<p class="muted small">This server is reached by an IP address. Type the name its certificate is for.</p>{/if}
				<label>
					Name of the certificate in TrueNAS
					<input type="text" bind:value={certName} maxlength="60" autocomplete="off" spellcheck="false" />
				</label>
				<div class="grid">
					<label>
						DNS authenticator
						<select bind:value={authenticator}>
							<option value="">{choices.authenticators.length ? 'Choose…' : 'None yet'}</option>
							{#each choices.authenticators as a (a.id)}<option value={String(a.id)}>{a.name}</option>{/each}
						</select>
					</label>
					<label>
						Service
						<select bind:value={directory}>
							{#each choices.directories as d (d.uri)}<option value={d.uri}>{d.label}</option>{/each}
						</select>
					</label>
				</div>
				{#if !choices.authenticators.length}
					<p class="muted small">Make one in TrueNAS first: Credentials, Certificates, ACME DNS-Authenticators (for Cloudflare, an API token that may edit the zone's DNS). Then come back.</p>
				{/if}
				{#if staging}<p class="muted small">The test directory makes certificates that nobody trusts. Use it to check that the DNS step works; Remora won't switch the web interface to one.</p>{/if}
				<label class="check">
					<input type="checkbox" bind:checked={terms} />
					<span>I accept the ACME service's terms (<a href={choices.termsUrl} target="_blank" rel="noopener noreferrer">Let's Encrypt subscriber agreement</a>)</span>
				</label>
				{#if message}<p class="error" role="alert">{message}</p>{/if}
				{#if busy}<p class="muted small" role="status">Asking the service and waiting for the DNS record to spread. This can take a few minutes; keep this open.</p>
				{:else if issueProblem}<p class="muted small" role="status">Not ready: {issueProblem}</p>{/if}
				<div class="buttons">
					<span class="spacer"></span>
					<button type="button" onclick={() => onclose(false)} disabled={busy}>Cancel</button>
					<button type="submit" class="primary" disabled={busy || !!issueProblem}>{busy ? 'Working…' : 'Get certificate'}</button>
				</div>
			</form>
		{:else}
			<div class="steps">
				<p>The web interface of this server changes from {current ? `${current}` : 'its current certificate'} to <strong>{use!.name}</strong>.</p>
				<ol class="small">
					<li>TrueNAS restarts its web interface (a few seconds; NFS, SMB and everything else keep running).</li>
					<li>
						Remora checks that the interface presents the new certificate, then
						{#if trust === 'chain'}removes its pinned fingerprint for this server: the certificate must chain to a public authority instead, which keeps working when TrueNAS renews it.
						{:else}pins the new certificate's fingerprint for this server.{/if}
					</li>
					<li>Once Remora is connected again it confirms the change to TrueNAS. If it can't, TrueNAS goes back to the old certificate by itself after 3 minutes, and Remora restores its old setting.</li>
				</ol>
				<p class="muted small">Browsers will see the new certificate once the interface is back. Anything else that pins the old certificate (a script, another monitor) has to be told.</p>
			</div>
			<label>
				Type the certificate's name to confirm
				<input type="text" bind:value={typed} autocomplete="off" spellcheck="false" placeholder={use!.name} />
			</label>
			{#if message}<p class="error" role="alert">{message}</p>{/if}
			{#if busy}<p class="muted small" role="status">Switching and checking the connection. This can take up to two minutes; keep this open.</p>{/if}
			<div class="buttons">
				<span class="spacer"></span>
				<button type="button" onclick={() => onclose(false)} disabled={busy}>Cancel</button>
				<button type="button" class="primary" onclick={switchTo} disabled={busy || typed !== use!.name}>{busy ? 'Switching…' : 'Use this certificate'}</button>
			</div>
		{/if}
	</div>
</dialog>

<style>
	dialog {
		width: min(580px, calc(100vw - 2rem));
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--panel);
		color: var(--text);
	}
	dialog::backdrop {
		background: #0007;
	}
	.body,
	form {
		display: grid;
		gap: 0.8rem;
	}
	.body {
		padding: 1.25rem;
	}
	h2 {
		margin: 0;
		font-size: 1.05rem;
		text-transform: none;
		letter-spacing: 0;
		color: var(--text);
		overflow-wrap: anywhere;
	}
	p {
		margin: 0;
	}
	label {
		display: grid;
		gap: 0.3rem;
		font-size: 0.85rem;
		font-weight: 600;
	}
	label .muted {
		font-weight: 400;
	}
	input[type='text'],
	select,
	textarea {
		font: inherit;
		font-weight: 400;
		color: inherit;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.45rem 0.6rem;
	}
	textarea {
		resize: vertical;
	}
	.grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.8rem;
	}
	.check {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
		font-weight: 400;
	}
	.check input {
		margin-top: 0.2rem;
	}
	.steps {
		display: grid;
		gap: 0.6rem;
	}
	.steps ol {
		margin: 0;
		padding-left: 1.2rem;
		display: grid;
		gap: 0.3rem;
	}
	.small {
		font-size: 0.8rem;
	}
	.buttons {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		flex-wrap: wrap;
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
	.primary {
		background: var(--accent);
		border-color: var(--accent);
		color: #fff;
	}
	.error {
		color: var(--bad);
	}
	.ok-text {
		color: var(--ok, var(--text));
	}
</style>
