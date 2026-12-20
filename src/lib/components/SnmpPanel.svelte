<script lang="ts">
	/**
	 * The SNMP service settings: what is set now and, for admins, an inline form. The community string and the SNMPv3 secrets are write-only: never shown, a field left empty keeps what is
	 * saved. Only what differs is sent; the server checks again on a fresh read.
	 */
	import { invalidateAll } from '$app/navigation';
	import { snmpAfter, snmpChangeSet, snmpNeedsPublicTick, snmpValueProblems, snmpWarnings, type SnmpAuthType, type SnmpChange, type SnmpPrivProto, type SnmpSecrets, type SnmpSettingsResponse } from '#lib/snmp-settings.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		snmp: SnmpSettingsResponse;
		canWrite: boolean;
	}
	let { snmp, canWrite }: Props = $props();

	const cur = $derived(snmp.snmp);
	let editing = $state(false);
	let location = $state('');
	let contact = $state('');
	let traps = $state(false);
	let zilstat = $state(false);
	let logLevel = $state('3');
	let v3 = $state(false);
	let v3Username = $state('');
	let v3AuthType = $state<SnmpAuthType>('');
	let v3PrivProto = $state<SnmpPrivProto>(null);
	let community = $state('');
	let v3Password = $state('');
	let v3PrivPassphrase = $state('');
	let acceptPublic = $state(false);
	let busy = $state(false);
	let msg = $state<{ ok: boolean; text: string } | null>(null);

	function open(): void {
		if (!cur) return;
		location = cur.location;
		contact = cur.contact;
		traps = cur.traps;
		zilstat = cur.zilstat;
		logLevel = String(cur.logLevel);
		v3 = cur.v3;
		v3Username = cur.v3Username;
		v3AuthType = cur.v3AuthType;
		v3PrivProto = cur.v3PrivProto;
		community = '';
		v3Password = '';
		v3PrivPassphrase = '';
		acceptPublic = false;
		msg = null;
		editing = true;
	}

	const typed = $derived<SnmpChange>({ location: location.trim(), contact: contact.trim(), traps, zilstat, logLevel: /^\d$/.test(logLevel.trim()) ? Number(logLevel.trim()) : NaN, v3, v3Username: v3Username.trim(), v3AuthType, v3PrivProto });
	const secrets = $derived<SnmpSecrets>({
		...(community !== '' ? { community } : {}),
		...(v3Password !== '' ? { v3Password } : {}),
		...(v3PrivPassphrase !== '' ? { v3PrivPassphrase } : {})
	});
	const changes = $derived(cur ? snmpChangeSet(cur, typed) : {});
	const count = $derived(Object.keys(changes).length + Object.keys(secrets).length);
	const problems = $derived(cur ? snmpValueProblems(changes, secrets, snmpAfter(cur, changes, secrets), cur) : []);
	const warnings = $derived(cur ? snmpWarnings(cur, changes, secrets) : []);
	const needsPublic = $derived(snmpNeedsPublicTick(secrets));
	const ready = $derived(!busy && count > 0 && problems.length === 0 && (!needsPublic || acceptPublic));

	async function save(): Promise<void> {
		if (!ready) return;
		busy = true;
		msg = null;
		const r = await postJson('/api/system/snmp', { changes, ...secrets, acceptPublicCommunity: acceptPublic });
		busy = false;
		if (!r.ok) {
			msg = { ok: false, text: r.message };
			return;
		}
		community = v3Password = v3PrivPassphrase = '';
		editing = false;
		msg = { ok: true, text: snmp.state === 'RUNNING' ? 'The SNMP settings were changed.' : 'The SNMP settings were changed. The service is not running, so they apply when it is started.' };
		await invalidateAll();
	}
	const yes = (v: boolean): string => (v ? 'On' : 'Off');
	const LEVELS = ['0 emergency', '1 alert', '2 critical', '3 error', '4 warning', '5 notice', '6 info', '7 debug'];
</script>

<section class="panel block" aria-label="SNMP">
	<div class="sec-head">
		<h2>SNMP</h2>
		{#if snmp.state}<span class="badge {snmp.state === 'RUNNING' ? 'ok' : ''}">{snmp.state === 'RUNNING' ? 'Running' : snmp.state.charAt(0) + snmp.state.slice(1).toLowerCase()}{snmp.atBoot === null ? '' : snmp.atBoot ? ', starts at boot' : ', does not start at boot'}</span>{/if}
		<span class="spacer"></span>
		{#if canWrite && cur && !editing}<button type="button" onclick={open}>Change…</button>{/if}
	</div>
	{#if snmp.problems.length}<p class="error-text" role="alert">{snmp.problems.join(' ')}</p>{/if}
	{#if msg && !editing}<p class={msg.ok ? 'ok' : 'error-text'} role="status">{msg.text}</p>{/if}
	{#if cur}
		<dl>
			<div><dt>Location</dt><dd>{cur.location || 'Not set'}</dd></div>
			<div><dt>Contact</dt><dd>{cur.contact || 'Not set'}</dd></div>
			<div><dt>Community string</dt><dd>{cur.publicCommunity ? 'public (the well-known default)' : 'Set (not shown)'}</dd></div>
			<div><dt>SNMPv3</dt><dd>{cur.v3 ? `On, user ${cur.v3Username}, ${cur.v3AuthType || 'no authentication'}${cur.v3PrivProto ? `, ${cur.v3PrivProto} privacy` : ', no privacy'}` : 'Off'}</dd></div>
			<div><dt>Traps</dt><dd>{yes(cur.traps)}</dd></div>
			<div><dt>Log level</dt><dd>{LEVELS[cur.logLevel] ?? cur.logLevel}</dd></div>
			<div><dt>ZFS statistics</dt><dd>{yes(cur.zilstat)}</dd></div>
			<div><dt>Extra daemon options</dt><dd>{cur.hasExtraOptions ? 'Set (not shown)' : 'None'}</dd></div>
		</dl>
		{#if cur.publicCommunity && snmp.state === 'RUNNING'}<p class="warn small" role="status">The community string is the well-known <span class="mono">public</span>: anyone who can reach the SNMP port can read this server's status. Set another one.</p>{/if}
		<p class="muted small">The community string and the SNMPv3 secrets are never shown. The free-text daemon options are shown only; change them in TrueNAS.</p>
	{/if}

	{#if editing && cur}
		<form class="edit" onsubmit={(e) => (e.preventDefault(), void save())}>
			<label><span>Location <span class="muted">(optional)</span></span><input type="text" bind:value={location} autocomplete="off" /></label>
			<label><span>Contact <span class="muted">(optional; an e-mail address or a name)</span></span><input type="text" bind:value={contact} autocomplete="off" /></label>
			<label><span>New community string <span class="muted">(empty: keep it; never shown again)</span></span><input type="password" bind:value={community} autocomplete="new-password" /></label>
			<fieldset>
				<legend>SNMPv3</legend>
				<label class="check"><input type="checkbox" bind:checked={v3} /> <span>Allow SNMP version 3</span></label>
				{#if v3}
					<label><span>User name</span><input type="text" bind:value={v3Username} autocomplete="off" spellcheck="false" /></label>
					<label><span>Authentication</span>
						<select bind:value={v3AuthType}>
							<option value="">None</option>
							<option value="SHA">SHA</option>
							<option value="MD5">MD5 (weak)</option>
						</select>
					</label>
					<label><span>New password <span class="muted">({cur.v3 ? 'empty: keep it; ' : 'needed to switch it on; '}8 to 64 characters, never shown again)</span></span><input type="password" bind:value={v3Password} autocomplete="new-password" /></label>
					<label><span>Privacy (encryption)</span>
						<select bind:value={v3PrivProto}>
							<option value={null}>None</option>
							<option value="AES">AES</option>
							<option value="DES">DES (weak)</option>
						</select>
					</label>
					{#if v3PrivProto !== null}
						<label><span>New privacy passphrase <span class="muted">({cur.v3PrivProto === v3PrivProto ? 'empty: keep it; ' : 'needed for this protocol; '}8 to 64 characters, never shown again)</span></span><input type="password" bind:value={v3PrivPassphrase} autocomplete="new-password" /></label>
					{/if}
				{/if}
			</fieldset>
			<label class="check"><input type="checkbox" bind:checked={traps} /> <span>Send traps</span></label>
			<label class="check"><input type="checkbox" bind:checked={zilstat} /> <span>Collect ZFS statistics for SNMP</span></label>
			<label><span>Log level</span>
				<select bind:value={logLevel}>
					{#each LEVELS as l, i (i)}<option value={String(i)}>{l}</option>{/each}
				</select>
			</label>
			{#each warnings as w (w)}<p class="warn small" role="status">{w}</p>{/each}
			{#if needsPublic}
				<label class="check"><input type="checkbox" bind:checked={acceptPublic} /> <span>I know anyone who can reach the SNMP port can read this server's status with that community string.</span></label>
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
	input[type='text'],
	input[type='password'],
	select {
		width: 100%;
		box-sizing: border-box;
		max-width: 24rem;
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
