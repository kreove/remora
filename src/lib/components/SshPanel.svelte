<script lang="ts">
	/**
	 * The SSH service settings: what is set now, and for admins an inline form for the short list that can be changed. Only what differs is sent; the server checks again on a fresh read.
	 */
	import { invalidateAll } from '$app/navigation';
	import { sshChangeSet, sshCutsOff, sshValueProblems, sshWarnings, type SshSettingsResponse } from '#lib/ssh-settings.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		ssh: SshSettingsResponse;
		canWrite: boolean;
	}
	let { ssh, canWrite }: Props = $props();

	const cur = $derived(ssh.ssh);
	let editing = $state(false);
	let port = $state('');
	let ifaces = $state<string[]>([]);
	let passwordAuth = $state(false);
	let tcpForwarding = $state(false);
	let compression = $state(false);
	let accept = $state(false);
	let busy = $state(false);
	let msg = $state<{ ok: boolean; text: string } | null>(null);

	function open(): void {
		if (!cur) return;
		port = String(cur.tcpPort);
		ifaces = [...cur.bindIfaces];
		passwordAuth = cur.passwordAuth;
		tcpForwarding = cur.tcpForwarding;
		compression = cur.compression;
		accept = false;
		msg = null;
		editing = true;
	}

	const portNumber = $derived(/^\d{1,5}$/.test(port.trim()) ? Number(port.trim()) : NaN);
	const changes = $derived(cur ? sshChangeSet(cur, { tcpPort: portNumber, bindIfaces: ifaces, passwordAuth, tcpForwarding, compression }) : {});
	const count = $derived(Object.keys(changes).length);
	const problems = $derived(Number.isNaN(portNumber) ? ['The port must be a whole number from 1 to 65535.'] : sshValueProblems(changes, ssh.interfaces));
	const warnings = $derived(cur ? sshWarnings(changes, cur) : []);
	const needsTick = $derived(ssh.state === 'RUNNING' && sshCutsOff(changes));
	const ready = $derived(!busy && count > 0 && problems.length === 0 && (!needsTick || accept));

	async function save(): Promise<void> {
		if (!ready) return;
		busy = true;
		msg = null;
		const r = await postJson('/api/system/ssh', { changes, acceptCutOff: accept });
		busy = false;
		if (!r.ok) {
			msg = { ok: false, text: r.message };
			return;
		}
		editing = false;
		msg = { ok: true, text: 'The SSH settings were changed.' };
		await invalidateAll();
	}
	const toggle = (list: string[], v: string, on: boolean): string[] => (on ? (list.includes(v) ? list : [...list, v]) : list.filter((x) => x !== v));
	const yes = (v: boolean): string => (v ? 'On' : 'Off');
</script>

<section class="panel block" aria-label="SSH">
	<div class="sec-head">
		<h2>SSH</h2>
		{#if ssh.state}<span class="badge {ssh.state === 'RUNNING' ? 'ok' : ''}">{ssh.state === 'RUNNING' ? 'Running' : ssh.state.charAt(0) + ssh.state.slice(1).toLowerCase()}{ssh.atBoot === null ? '' : ssh.atBoot ? ', starts at boot' : ', does not start at boot'}</span>{/if}
		<span class="spacer"></span>
		{#if canWrite && cur && ssh.interfaces && !editing}<button type="button" onclick={open}>Change…</button>{/if}
	</div>
	{#if ssh.problems.length}<p class="error-text" role="alert">{ssh.problems.join(' ')}</p>{/if}
	{#if msg && !editing}<p class={msg.ok ? 'ok' : 'error-text'} role="status">{msg.text}</p>{/if}
	{#if cur}
		<dl>
			<div><dt>Port</dt><dd class="mono">{cur.tcpPort}</dd></div>
			<div><dt>Listens on</dt><dd class="mono">{cur.bindIfaces.length ? cur.bindIfaces.join(', ') : 'Every interface'}</dd></div>
			<div><dt>Password sign-in</dt><dd>{yes(cur.passwordAuth)}</dd></div>
			<div><dt>TCP forwarding</dt><dd>{yes(cur.tcpForwarding)}</dd></div>
			<div><dt>Compression</dt><dd>{yes(cur.compression)}</dd></div>
			<div><dt>Kerberos sign-in</dt><dd>{yes(cur.kerberosAuth)}</dd></div>
			<div><dt>Password sign-in limited to groups</dt><dd>{cur.passwordLoginGroups.length ? cur.passwordLoginGroups.join(', ') : 'No'}</dd></div>
			<div><dt>Old ciphers allowed</dt><dd>{cur.weakCiphers.length ? cur.weakCiphers.join(', ') : 'None'}</dd></div>
			<div><dt>Extra daemon options</dt><dd>{cur.hasExtraOptions ? 'Set (not shown)' : 'None'}</dd></div>
		</dl>
		{#if cur.passwordAuth}<p class="muted small">Password sign-in is on. Public keys are safer; turn passwords off once every account that needs SSH has a key.</p>{/if}
		<p class="muted small">Replication between servers uses SSH, to the port set here. Kerberos, the password groups, old ciphers, extra options and the host keys are shown only; change them in TrueNAS.</p>
	{/if}

	{#if editing && cur && ssh.interfaces}
		<form class="edit" onsubmit={(e) => (e.preventDefault(), void save())}>
			<label>
				<span>Port</span>
				<input type="text" inputmode="numeric" bind:value={port} autocomplete="off" />
			</label>
			<fieldset>
				<legend>Listen on</legend>
				<p class="muted small">None ticked: every interface.</p>
				{#each ssh.interfaces as i (i)}
					<label class="check"><input type="checkbox" checked={ifaces.includes(i)} onchange={(e) => (ifaces = toggle(ifaces, i, e.currentTarget.checked))} /> <span class="mono">{i}</span></label>
				{/each}
			</fieldset>
			<label class="check"><input type="checkbox" bind:checked={passwordAuth} /> <span>Allow signing in with a password</span></label>
			<label class="check"><input type="checkbox" bind:checked={tcpForwarding} /> <span>Allow TCP forwarding (tunnels)</span></label>
			<label class="check"><input type="checkbox" bind:checked={compression} /> <span>Compress the connection</span></label>
			{#each warnings as w (w)}<p class="warn small" role="status">{w}</p>{/each}
			{#if needsTick}
				<label class="check"><input type="checkbox" bind:checked={accept} /> <span>I know access over SSH may end while the service applies this.</span></label>
			{/if}
			{#if problems.length && count > 0}<p class="error-text small" role="alert">{problems[0]}</p>{/if}
			{#if msg && !msg.ok}<p class="error-text" role="alert">{msg.text}</p>{/if}
			<div class="row">
				<span class="muted small">{count === 0 ? 'Nothing is changed yet.' : `${count} ${count === 1 ? 'setting' : 'settings'} changed`}</span>
				<span class="spacer"></span>
				<button type="button" onclick={() => (editing = false)} disabled={busy}>Cancel</button>
				<button type="submit" class="primary" disabled={!ready}>{busy ? 'Working…' : 'Save'}</button>
			</div>
		</form>
	{/if}
</section>

<style>
	.panel {
		margin-top: 0.8rem;
	}
	.sec-head {
		display: flex;
		align-items: center;
		gap: 0.7rem;
		flex-wrap: wrap;
		margin-bottom: 0.6rem;
	}
	.sec-head h2 {
		margin: 0;
		font-size: 1.05rem;
	}
	.spacer {
		flex: 1;
	}
	.badge {
		padding: 0.1rem 0.55rem;
		border-radius: 999px;
		border: 1px solid var(--border);
		font-size: 0.78rem;
	}
	.badge.ok {
		color: var(--ok, #2a7);
		border-color: currentColor;
	}
	dl {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
		gap: 0.6rem 1.2rem;
		margin: 0 0 0.6rem;
	}
	dl div {
		display: grid;
		gap: 0.1rem;
	}
	dt {
		color: var(--muted);
		font-size: 0.8rem;
	}
	dd {
		margin: 0;
		word-break: break-word;
	}
	.mono {
		font-family: var(--mono, monospace);
	}
	.small {
		font-size: 0.8rem;
		margin: 0.3rem 0;
	}
	.warn {
		color: var(--warn, #b80);
	}
	.ok {
		color: var(--ok, #2a7);
	}
	.error-text {
		color: var(--bad);
	}
	.edit {
		display: grid;
		gap: 0.7rem;
		margin-top: 0.8rem;
		max-width: 520px;
	}
	label {
		display: grid;
		gap: 0.3rem;
	}
	label.check {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
	}
	input[type='text'] {
		width: 100%;
		box-sizing: border-box;
		max-width: 12rem;
	}
	fieldset {
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 0.6rem 0.8rem;
		display: grid;
		gap: 0.4rem;
		margin: 0;
	}
	legend {
		padding: 0 0.3rem;
		font-size: 0.85rem;
		color: var(--muted);
	}
	fieldset p {
		margin: 0;
	}
	.row {
		display: flex;
		gap: 0.5rem;
		align-items: center;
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
