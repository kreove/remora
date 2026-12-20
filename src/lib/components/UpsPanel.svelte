<script lang="ts">
	/**
	 * The UPS service settings: what is set now and, for admins, an inline form. Only what differs is sent; the server checks again on a fresh read. The shutdown command and the free-text options
	 * are shown only (set in TrueNAS); the monitor password is write-only.
	 */
	import { invalidateAll } from '$app/navigation';
	import { upsAfter, upsChangeSet, upsRewiresMonitoring, upsShutsDownSooner, upsValueProblems, upsWarnings, type UpsChange, type UpsMode, type UpsSettingsResponse, type UpsTrigger } from '#lib/ups-settings.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		ups: UpsSettingsResponse;
		canWrite: boolean;
	}
	let { ups, canWrite }: Props = $props();

	const cur = $derived(ups.ups);
	let editing = $state(false);
	let mode = $state<UpsMode>('MASTER');
	let identifier = $state('');
	let description = $state('');
	let driver = $state('');
	let port = $state('');
	let remoteHost = $state('');
	let remotePort = $state('');
	let shutdown = $state<UpsTrigger>('LOWBATT');
	let shutdownTimer = $state('');
	let powerdown = $state(false);
	let noComm = $state('');
	let hostSync = $state('');
	let remoteMonitor = $state(false);
	let monitorUser = $state('');
	let monitorPassword = $state('');
	let acceptSooner = $state(false);
	let acceptRestart = $state(false);
	let busy = $state(false);
	let msg = $state<{ ok: boolean; text: string } | null>(null);

	function open(): void {
		if (!cur) return;
		mode = cur.mode;
		identifier = cur.identifier;
		description = cur.description;
		driver = cur.driver;
		port = cur.port;
		remoteHost = cur.remoteHost;
		remotePort = String(cur.remotePort);
		shutdown = cur.shutdown;
		shutdownTimer = String(cur.shutdownTimer);
		powerdown = cur.powerdown;
		noComm = cur.noCommWarnTime === null ? '' : String(cur.noCommWarnTime);
		hostSync = String(cur.hostSync);
		remoteMonitor = cur.remoteMonitor;
		monitorUser = cur.monitorUser;
		monitorPassword = '';
		acceptSooner = false;
		acceptRestart = false;
		msg = null;
		editing = true;
	}

	const whole = (s: string): number => (/^\d{1,6}$/.test(s.trim()) ? Number(s.trim()) : NaN);
	const typed = $derived<UpsChange>({
		mode,
		identifier: identifier.trim(),
		description: description.trim(),
		driver,
		port,
		remoteHost: remoteHost.trim(),
		remotePort: whole(remotePort),
		shutdown,
		shutdownTimer: whole(shutdownTimer),
		powerdown,
		noCommWarnTime: noComm.trim() === '' ? null : whole(noComm),
		hostSync: whole(hostSync),
		remoteMonitor,
		monitorUser: monitorUser.trim()
	});
	const newPassword = $derived(monitorPassword === '' ? undefined : monitorPassword);
	const changes = $derived(cur ? upsChangeSet(cur, typed) : {});
	const count = $derived(Object.keys(changes).length + (newPassword !== undefined ? 1 : 0));
	const nan = $derived(Object.values(changes).some((v) => typeof v === 'number' && Number.isNaN(v)));
	const problems = $derived(cur ? (nan ? ['The numbers must be whole numbers.'] : upsValueProblems(changes, upsAfter(cur, changes), ups.choices, newPassword)) : []);
	const warnings = $derived(cur ? upsWarnings(cur, changes, newPassword) : []);
	const needsSooner = $derived(cur ? upsShutsDownSooner(cur, changes) : false);
	const needsRestart = $derived(ups.state === 'RUNNING' && upsRewiresMonitoring(changes, newPassword));
	const ready = $derived(!busy && count > 0 && problems.length === 0 && (!needsSooner || acceptSooner) && (!needsRestart || acceptRestart));

	async function save(): Promise<void> {
		if (!ready) return;
		busy = true;
		msg = null;
		const r = await postJson('/api/system/ups', { changes, ...(newPassword !== undefined ? { monitorPassword: newPassword } : {}), acceptEarlierShutdown: acceptSooner, acceptRestart });
		busy = false;
		if (!r.ok) {
			msg = { ok: false, text: r.message };
			return;
		}
		monitorPassword = '';
		editing = false;
		msg = { ok: true, text: ups.state === 'RUNNING' ? 'The UPS settings were changed.' : 'The UPS settings were changed. The service is not running, so they apply when it is started.' };
		await invalidateAll();
	}
	const yes = (v: boolean): string => (v ? 'On' : 'Off');
	const driverLabel = (d: string): string => ups.choices?.drivers[d] ?? d;
</script>

<section class="panel block" aria-label="UPS">
	<div class="sec-head">
		<h2>UPS</h2>
		{#if ups.state}<span class="badge {ups.state === 'RUNNING' ? 'ok' : ''}">{ups.state === 'RUNNING' ? 'Running' : ups.state.charAt(0) + ups.state.slice(1).toLowerCase()}{ups.atBoot === null ? '' : ups.atBoot ? ', starts at boot' : ', does not start at boot'}</span>{/if}
		<span class="spacer"></span>
		{#if canWrite && cur && ups.choices && !editing}<button type="button" onclick={open}>Change…</button>{/if}
	</div>
	{#if ups.problems.length}<p class="error-text" role="alert">{ups.problems.join(' ')}</p>{/if}
	{#if msg && !editing}<p class={msg.ok ? 'ok' : 'error-text'} role="status">{msg.text}</p>{/if}
	{#if cur}
		<dl>
			<div><dt>Mode</dt><dd>{cur.mode === 'MASTER' ? 'Talks to the UPS itself (master)' : 'Watches a UPS on another server (slave)'}</dd></div>
			<div><dt>Identifier</dt><dd class="mono">{cur.identifier}</dd></div>
			{#if cur.description}<div><dt>Description</dt><dd>{cur.description}</dd></div>{/if}
			{#if cur.mode === 'MASTER'}
				<div><dt>Driver</dt><dd class="mono">{cur.driver || 'Not chosen yet'}</dd></div>
				<div><dt>Port</dt><dd class="mono">{cur.port || 'Not chosen yet'}</dd></div>
			{:else}
				<div><dt>Remote host</dt><dd class="mono">{cur.remoteHost || 'Not set'}:{cur.remotePort}</dd></div>
			{/if}
			<div><dt>Shuts the server down</dt><dd>{cur.shutdown === 'BATT' ? `After ${cur.shutdownTimer} seconds on battery` : 'When the battery is low'}</dd></div>
			<div><dt>Powers the UPS off afterwards</dt><dd>{yes(cur.powerdown)}</dd></div>
			<div><dt>Warns of no contact after</dt><dd>{cur.noCommWarnTime === null ? 'The default' : `${cur.noCommWarnTime} seconds`}</dd></div>
			<div><dt>Waits for other hosts up to</dt><dd>{cur.hostSync} seconds</dd></div>
			<div><dt>Remote monitoring</dt><dd>{yes(cur.remoteMonitor)}</dd></div>
			<div><dt>Monitor user</dt><dd class="mono">{cur.monitorUser}</dd></div>
			<div><dt>Shutdown command</dt><dd class="mono">{cur.shutdownCmd ?? 'poweroff (the default)'}</dd></div>
			<div><dt>Extra driver and daemon options</dt><dd>{cur.hasExtraOptions ? 'Set (not shown)' : 'None'}</dd></div>
		</dl>
		{#if cur.remoteMonitor}<p class="muted small">Remote monitoring is on. The monitor account can order this server to shut down over the network; its password is never shown, set a new one below if unsure.</p>{/if}
		{#if ups.state !== 'RUNNING'}<p class="muted small">The UPS service is not running, so a power cut will not shut this server down. Start it on the System page once the settings are right.</p>{/if}
		{#if cur.driver === '' || cur.port === ''}<p class="warn small" role="status">No driver or port is chosen yet. TrueNAS saves no UPS setting until both are: choose them in the first change.</p>{/if}
		<p class="muted small">The shutdown command (TrueNAS runs it as root) and the free-text options are shown only; change them in TrueNAS.</p>
	{/if}

	{#if editing && cur && ups.choices}
		<form class="edit" onsubmit={(e) => (e.preventDefault(), void save())}>
			<fieldset>
				<legend>What is watched</legend>
				<label class="check"><input type="radio" bind:group={mode} value="MASTER" /> <span>This server is connected to the UPS</span></label>
				<label class="check"><input type="radio" bind:group={mode} value="SLAVE" /> <span>The UPS is connected to another server; watch that one</span></label>
				{#if mode === 'MASTER'}
					<label><span>Driver</span>
						<select bind:value={driver}>
							{#if cur.driver === ''}<option value="" disabled>Choose a driver</option>{/if}
							{#each Object.keys(ups.choices.drivers).sort() as d (d)}<option value={d}>{driverLabel(d)}</option>{/each}
						</select>
					</label>
					<label><span>Port</span>
						<select bind:value={port}>
							{#if cur.port === ''}<option value="" disabled>Choose a port</option>{/if}
							{#each ups.choices.ports as p (p)}<option value={p}>{p}</option>{/each}
						</select>
					</label>
				{:else}
					<label><span>Remote host</span><input type="text" bind:value={remoteHost} autocomplete="off" spellcheck="false" /></label>
					<label><span>Remote port</span><input type="text" inputmode="numeric" bind:value={remotePort} autocomplete="off" /></label>
				{/if}
				<label><span>Identifier</span><input type="text" bind:value={identifier} autocomplete="off" spellcheck="false" /></label>
				<label><span>Description <span class="muted">(optional)</span></span><input type="text" bind:value={description} autocomplete="off" /></label>
			</fieldset>
			<fieldset>
				<legend>When the power fails</legend>
				<label class="check"><input type="radio" bind:group={shutdown} value="LOWBATT" /> <span>Shut the server down when the battery is low</span></label>
				<label class="check"><input type="radio" bind:group={shutdown} value="BATT" /> <span>Shut the server down after it has been on battery for a while</span></label>
				<label><span>Seconds on battery before the shutdown <span class="muted">(only counts for the second choice)</span></span><input type="text" inputmode="numeric" bind:value={shutdownTimer} autocomplete="off" disabled={shutdown !== 'BATT'} /></label>
				<label class="check"><input type="checkbox" bind:checked={powerdown} /> <span>Switch the UPS off after the server has shut down</span></label>
				<label><span>Seconds to wait for other servers to shut down</span><input type="text" inputmode="numeric" bind:value={hostSync} autocomplete="off" /></label>
				<label><span>Warn that the UPS cannot be reached after (seconds) <span class="muted">(empty: the default)</span></span><input type="text" inputmode="numeric" bind:value={noComm} autocomplete="off" /></label>
			</fieldset>
			<fieldset>
				<legend>Other machines</legend>
				<label class="check"><input type="checkbox" bind:checked={remoteMonitor} /> <span>Let other machines on the network read this UPS</span></label>
				<label><span>Monitor user</span><input type="text" bind:value={monitorUser} autocomplete="off" spellcheck="false" /></label>
				<label><span>New monitor password <span class="muted">(empty: keep it, but needed to switch remote monitoring on; 8 to 64 characters, never shown again)</span></span><input type="password" bind:value={monitorPassword} autocomplete="new-password" /></label>
			</fieldset>
			{#each warnings as w (w)}<p class="warn small" role="status">{w}</p>{/each}
			{#if needsSooner}
				<label class="check"><input type="checkbox" bind:checked={acceptSooner} /> <span>I know the server may now shut down sooner, even on a short flicker.</span></label>
			{/if}
			{#if needsRestart}
				<label class="check"><input type="checkbox" bind:checked={acceptRestart} /> <span>I know the UPS service restarts, and that a wrong value leaves the server blind to a power cut.</span></label>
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
