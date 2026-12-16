<script lang="ts">
	import { draftOf, gatewayProblem, normalizeDraft, RISKY_SETTINGS, settingsChanged, settingsProblems, type SettingsDraft } from '#lib/net-edit.ts';
	import type { NetInterface, NetSettings } from '#lib/network.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		settings: NetSettings;
		interfaces: NetInterface[];
		onclose: (changed: boolean) => void;
	}
	let { settings, interfaces, onclose }: Props = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let busy = $state(false);
	let message = $state<string | null>(null);

	// svelte-ignore state_referenced_locally
	const start = draftOf(settings);
	let hostname = $state(start.hostname);
	let domain = $state(start.domain);
	let gateway4 = $state(start.gateway4);
	let gateway6 = $state(start.gateway6);
	let nameservers = $state(start.nameservers.join('\n'));
	let searchDomains = $state(start.searchDomains.join('\n'));
	let typed = $state('');

	const lines = (t: string): string[] => t.split(/[\n,\s]+/).map((x) => x.trim()).filter(Boolean);
	const draft = $derived<SettingsDraft>({ hostname, domain, gateway4, gateway6, nameservers: lines(nameservers), searchDomains: lines(searchDomains) });
	const changed = $derived(settingsChanged(start, draft));
	const risky = $derived(changed.some((c) => RISKY_SETTINGS.includes(c)));
	const problem = $derived.by(() => {
		const p = settingsProblems(draft);
		if (p.length) return p[0]!;
		if (!changed.length) return 'Nothing is changed yet.';
		if (changed.includes('IPv4 gateway')) {
			const g = gatewayProblem(normalizeDraft(draft).gateway4, interfaces);
			if (g) return g;
		}
		if (risky && typed !== start.hostname) return `Type the current host name, ${start.hostname}, to confirm.`;
		return null;
	});

	async function save(e: SubmitEvent) {
		e.preventDefault();
		if (problem) return;
		busy = true;
		message = null;
		const r = await postJson('/api/network', { action: 'net-settings', settings: normalizeDraft(draft), confirm: typed });
		busy = false;
		if (!r.ok) {
			message = r.message;
			return;
		}
		onclose(true);
	}

	$effect(() => {
		dialog?.showModal();
	});
</script>

<dialog bind:this={dialog} oncancel={(e) => (busy ? e.preventDefault() : onclose(false))} aria-labelledby="netset-title">
	<form onsubmit={save}>
		<h2 id="netset-title">Names and routes</h2>
		<p class="muted small">Applied at once. TrueNAS gives no way back for these, so a wrong gateway or name server stays until someone fixes it. The server's own addresses are changed on the interfaces, not here.</p>
		<div class="grid">
			<label>
				Host name
				<input type="text" bind:value={hostname} autocomplete="off" spellcheck="false" />
			</label>
			<label>
				Domain
				<input type="text" bind:value={domain} autocomplete="off" spellcheck="false" />
			</label>
			<label>
				IPv4 gateway <span class="muted">(empty: none)</span>
				<input type="text" bind:value={gateway4} autocomplete="off" spellcheck="false" placeholder="10.0.0.1" />
			</label>
			<label>
				IPv6 gateway <span class="muted">(empty: none)</span>
				<input type="text" bind:value={gateway6} autocomplete="off" spellcheck="false" />
			</label>
		</div>
		<div class="grid">
			<label>
				Name servers <span class="muted">(one per line, up to 3)</span>
				<textarea bind:value={nameservers} rows="3" spellcheck="false" autocomplete="off"></textarea>
			</label>
			<label>
				Search domains <span class="muted">(one per line, up to 5)</span>
				<textarea bind:value={searchDomains} rows="3" spellcheck="false" autocomplete="off"></textarea>
			</label>
		</div>
		{#if changed.includes('host name')}
			<p class="warn small">A new host name changes how this server is known on the network. Anything that reaches it by name (shares, the cluster's NFS mounts, a domain join) has to follow. Remora reaches it by the address or name saved on the Servers page.</p>
		{/if}
		{#if changed.includes('IPv4 gateway') || changed.includes('IPv6 gateway')}
			<p class="warn small">The gateway is how this server reaches anything outside its own network. If it is wrong, Remora may lose it too.</p>
		{/if}
		{#if changed.includes('name servers') && lines(nameservers).length === 0}
			<p class="warn small">With no name server this server can not look up names at all (the domain controller, update servers, mail).</p>
		{/if}
		{#if risky}
			<label>
				Type the current host name to confirm
				<input type="text" bind:value={typed} autocomplete="off" spellcheck="false" placeholder={start.hostname} />
			</label>
		{/if}
		{#if message}<p class="error" role="alert">{message}</p>{/if}
		{#if problem && changed.length}<p class="muted small" role="status">Not ready: {problem}</p>{/if}
		<div class="buttons">
			<span class="spacer"></span>
			<button type="button" onclick={() => onclose(false)} disabled={busy}>Cancel</button>
			<button type="submit" class="primary" disabled={busy || !!problem}>{busy ? 'Saving…' : 'Save'}</button>
		</div>
	</form>
</dialog>

<style>
	dialog {
		width: min(620px, calc(100vw - 2rem));
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--panel);
		color: var(--text);
	}
	dialog::backdrop {
		background: #0007;
	}
	form {
		display: grid;
		gap: 0.8rem;
		padding: 1.25rem;
	}
	h2 {
		margin: 0;
		font-size: 1.05rem;
		text-transform: none;
		letter-spacing: 0;
		color: var(--text);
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
	textarea {
		font: inherit;
		font-weight: 400;
		color: inherit;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.45rem 0.6rem;
		min-width: 0;
	}
	textarea {
		resize: vertical;
		font-family: var(--mono);
	}
	.grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.8rem;
	}
	@media (max-width: 560px) {
		.grid {
			grid-template-columns: 1fr;
		}
	}
	.small {
		font-size: 0.8rem;
	}
	.warn {
		color: var(--warn, var(--text));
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
</style>
