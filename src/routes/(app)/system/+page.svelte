<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { formatDateTime, formatRelative } from '#lib/format.ts';
	import { href } from '#lib/href.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import { getViewer } from '#lib/viewer.ts';
	import { postJson } from '#lib/write.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let loading = $state(false);

	const live = getLive();
	const viewer = getViewer();
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);

	// --- Power: restart or shut the server down. TrueNAS lets only a full administrator do it, so the login is typed here for this one action
	// and Remora forgets it (never stored, logged or shown again). The server's name is typed again to confirm. ---
	const hostname = $derived(live.system?.hostname ?? '');
	const canPower = $derived(!!viewer?.isAdmin);
	let powerAsk = $state<'reboot' | 'shutdown' | null>(null);
	let powerUser = $state('');
	let powerPassword = $state('');
	let powerOtp = $state('');
	let powerTyped = $state('');
	let powerNote = $state<{ ok: boolean; text: string } | null>(null);

	function openPower(action: 'reboot' | 'shutdown'): void {
		powerAsk = action;
		powerPassword = '';
		powerOtp = '';
		powerTyped = '';
		powerNote = null;
	}

	async function sendPower(): Promise<void> {
		if (!powerAsk) return;
		const action = powerAsk;
		busy = true;
		powerNote = null;
		const r = await postJson('/api/system/power', { action, confirm: powerTyped.trim(), admin: { username: powerUser.trim(), password: powerPassword, ...(powerOtp.trim() ? { otp: powerOtp.trim() } : {}) } });
		busy = false;
		powerPassword = '';
		powerOtp = '';
		if (r.ok) {
			powerAsk = null;
			powerTyped = '';
			powerNote = { ok: true, text: action === 'reboot' ? `${hostname} is restarting (TrueNAS waits about 10 seconds first). Remora shows it as unreachable until it is back, usually a few minutes.` : `${hostname} is shutting down (TrueNAS waits about 10 seconds first). It stays off until someone switches it on at the machine or through its remote management; Remora cannot do that.` };
		} else powerNote = { ok: false, text: r.message };
	}

	// --- Every service TrueNAS lists: start, stop, restart, and whether it starts at boot. The server checks the state again and the typed name for stop and restart. ---
	type Action = 'start' | 'stop' | 'restart';
	let ask = $state<{ service: string; label: string; action: Action } | null>(null);
	let typed = $state('');
	let busy = $state(false);
	let note = $state<{ ok: boolean; text: string } | null>(null);

	function open(service: string, label: string, action: Action): void {
		ask = { service, label, action };
		bootAsk = null;
		typed = '';
		note = null;
	}

	async function run(): Promise<void> {
		if (!ask) return;
		const { service, action, label } = ask;
		busy = true;
		const r = await postJson('/api/system/service', { service, action, confirm: typed });
		busy = false;
		ask = null;
		const done = action === 'start' ? 'started' : action === 'stop' ? 'stopped' : 'restarted';
		note = r.ok ? { ok: true, text: `${label} ${done}.` } : { ok: false, text: r.message };
		await refresh();
	}

	// --- whether SMB or NFS starts at boot: a confirmation, then the server checks the setting again. It does not start or stop anything now. ---
	let bootAsk = $state<{ service: string; label: string; enable: boolean; sharesUsing: number } | null>(null);

	async function setBoot(): Promise<void> {
		if (!bootAsk) return;
		const { service, label, enable } = bootAsk;
		busy = true;
		const r = await postJson('/api/system/service-boot', { service, enable });
		busy = false;
		bootAsk = null;
		note = r.ok ? { ok: true, text: enable ? `${label} will start at boot.` : `${label} will no longer start at boot.` } : { ok: false, text: r.message };
		await refresh();
	}

	// --- installing the TrueNAS update on offer: a confirmation with the version typed, then a job. It never restarts the server. ---
	let updateAsk = $state(false);
	let updateTyped = $state('');
	let updateNote = $state<{ ok: boolean; text: string } | null>(null);

	async function installUpdate(version: string): Promise<void> {
		busy = true;
		updateNote = null;
		const r = await postJson('/api/system/update', { version, confirm: updateTyped.trim() });
		busy = false;
		if (r.ok) {
			updateAsk = false;
			updateTyped = '';
			updateNote = { ok: true, text: `Installing ${version}. It runs in the background (watch the job tray) and can take a while. The server is not restarted: restart it in TrueNAS when it suits.` };
			setTimeout(() => void refresh(), 5000);
		} else updateNote = { ok: false, text: r.message };
	}

	async function refresh(): Promise<void> {
		loading = true;
		try {
			await invalidateAll();
		} finally {
			loading = false;
		}
	}

	const system = $derived(data.system);
	const smb = $derived(data.smb);
	const smbRunning = $derived(!!data.system?.services.some((s) => s.name === 'cifs' && s.running));

	/** "12 s ago", "3 min ago": how long since a client last checked in. */
	function idle(seconds: number): string {
		if (seconds < 90) return `${seconds} s ago`;
		if (seconds < 5400) return `${Math.round(seconds / 60)} min ago`;
		return `${Math.round(seconds / 3600)} h ago`;
	}
</script>

<header class="page-head">
	<div>
		<h1>System</h1>
		<p class="muted small">Which services run on the server and whether TrueNAS has an update. Read from the server. Every service can be started, stopped and restarted, and set to start at boot or not (iSCSI targets, NVMe-oF subsystems and S3 buckets are on their own pages), and the TrueNAS update on offer can be installed (no restart). Time zone, time servers and web interface access are on the <a href={href('/system/settings')}>System settings</a> page.</p>
	</div>
	<div class="actions">
		<a class="button" href={href('/system/settings')}>System settings</a>
		{#if system}<span class="muted small" title={formatDateTime(system.readAt)}>Read {formatRelative(system.readAt)}</span>{/if}
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

{#if data.problem}
	<p class="panel error" role="alert">Could not read the system: {data.problem}</p>
{/if}

{#if system}
	{#each system.problems as p (p)}<p class="panel error" role="alert">{p}</p>{/each}

	{#if system.notes.length}
		<ul class="panel notes" aria-label="Worth a look">
			{#each system.notes as n (n.text)}<li class={n.tone}>{n.text}</li>{/each}
		</ul>
	{/if}

	<section class="panel block" aria-label="Services">
		<h2>Services</h2>
		<div class="scroll">
			<table>
				<thead><tr><th>Service</th><th>State</th><th>Starts at boot</th><th>Shares that need it</th><th></th>{#if canWrite}<th></th>{/if}</tr></thead>
				<tbody>
					{#each system.services as s (s.name)}
						<tr>
							<td>{s.label}{#if s.label !== s.name} <span class="muted small mono rawname">{s.name}</span>{/if}</td>
							<td><span class="badge {s.tone || ''}">{s.running ? 'Running' : s.state === 'STOPPED' ? 'Stopped' : s.state}</span></td>
							<td>
								{s.atBoot ? 'Yes' : 'No'}
								{#if canWrite}
									<button type="button" class="link-button" onclick={() => ((bootAsk = { service: s.name, label: s.label.split(' ')[0]!, enable: !s.atBoot, sharesUsing: s.sharesUsing }), (ask = null), (note = null))} disabled={busy}>{s.atBoot ? 'Turn off…' : 'Turn on…'}</button>
								{/if}
							</td>
							<td class="num">{s.sharesUsing || '–'}</td>
							<td class="muted small">{s.note ?? ''}</td>
							{#if canWrite}
								<td class="acts">
									{#if s.running}
										<button type="button" onclick={() => open(s.name, s.label.split(' ')[0]!, 'restart')} disabled={busy}>Restart…</button>
										<button type="button" onclick={() => open(s.name, s.label.split(' ')[0]!, 'stop')} disabled={busy}>Stop…</button>
									{:else}
										<button type="button" onclick={() => open(s.name, s.label.split(' ')[0]!, 'start')} disabled={busy}>Start…</button>
									{/if}
								</td>
							{/if}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		{#if ask}
			<div class="confirm" role="alertdialog" aria-label="Confirm">
				{#if ask.action === 'start'}
					<p>Start <strong>{ask.label}</strong>? It does not change whether it starts at boot.</p>
				{:else}
					<p>
						{ask.action === 'stop' ? 'Stop' : 'Restart'} <strong>{ask.label}</strong>? Everyone connected to it is disconnected{ask.action === 'restart' ? ' and can reconnect in a moment' : ' until it is started again'}.
						{#if ask.service === 'nfs'}
							{system.nfsClients !== null ? `${system.nfsClients} NFS client${system.nfsClients === 1 ? ' is' : 's are'} connected now` : 'NFS clients are connected'}, among them the cluster nodes whose storage lives here and Remora's own Files page. They pause for as long as a minute and a half while the server takes connections back.
						{:else if ask.service === 'iscsitarget'}
							Every client logged in to an iSCSI target is disconnected: a disk or datastore on it goes offline, and a hypervisor may pause or fail the machines that use it until it reconnects  The iSCSI page lists who is connected now.
						{:else if ask.service === 'nvmet'}
							Every host connected to an NVMe-oF subsystem is disconnected: a disk on it goes offline until it reconnects, and the machines that use it may pause or fail. The NVMe-oF page lists who is connected now.
						{:else if ask.service === 'ssh'}
							Every SSH session is ended, and nobody can sign in over SSH until it is started again. If SSH is how you would fix something, make sure you have another way in (the TrueNAS web interface or the console) first.
						{:else if ask.service === 's3'}
							Transfers in progress are cut off, and no bucket is served while it is stopped. The S3 page lists the buckets.
						{:else if ask.service === 'cifs'}
							Files that are open over SMB may lose unsaved changes.
						{:else}
							Whatever uses {ask.label} is disconnected while it is stopped or restarting.
						{/if}
						{ask.action === 'stop' ? 'Stopping does not change whether it starts at boot.' : ''}
					</p>
					<label>Type <code>{ask.service}</code> to confirm <input class="mono" bind:value={typed} autocomplete="off" spellcheck="false" aria-label="Service name" /></label>
				{/if}
				<div class="row">
					<button type="button" onclick={run} disabled={busy || (ask.action !== 'start' && typed.trim() !== ask.service)}>{busy ? 'Working…' : ask.action === 'start' ? 'Start' : ask.action === 'stop' ? 'Stop' : 'Restart'}</button>
					<button type="button" onclick={() => (ask = null)} disabled={busy}>Cancel</button>
				</div>
			</div>
		{/if}
		{#if bootAsk}
			<div class="confirm" role="alertdialog" aria-label="Confirm start at boot">
				<p>
					{#if bootAsk.enable}
						Make <strong>{bootAsk.label}</strong> start when the server boots? It does not start it now.
					{:else}
						Stop <strong>{bootAsk.label}</strong> from starting when the server boots? It keeps running until it is stopped or the server restarts.
						{#if bootAsk.sharesUsing > 0}{bootAsk.sharesUsing} enabled share{bootAsk.sharesUsing === 1 ? ' needs' : 's need'} it and will not work after a reboot until someone starts it.{/if}
					{/if}
				</p>
				<div class="row">
					<button type="button" onclick={setBoot} disabled={busy}>{busy ? 'Working…' : bootAsk.enable ? 'Start at boot' : 'Do not start at boot'}</button>
					<button type="button" onclick={() => (bootAsk = null)} disabled={busy}>Cancel</button>
				</div>
			</div>
		{/if}
		{#if note}<p class="small {note.ok ? 'muted' : 'err'}" role="status">{note.text}</p>{/if}
	</section>

	<section class="panel block" aria-label="NFS clients">
		<h2>NFS clients</h2>
		{#if system.nfsClientList.length}
			<p class="muted small">
				{system.nfsClientList.length} connected right now, busiest first. Open files and locks are what the client holds on the server at this moment.
			</p>
			<div class="scroll">
				<table>
					<thead>
						<tr><th>Client</th><th>Protocol</th><th class="num">Open files</th><th class="num">Locks</th><th>Last check-in</th></tr>
					</thead>
					<tbody>
						{#each system.nfsClientList as c (c.id)}
							<tr>
								<td>
									{c.name ?? c.address ?? 'unknown'}
									{#if c.name && c.address}<span class="mono muted rawname">{c.address}</span>{/if}
									{#if c.export}<span class="mono muted rawname">{c.export}</span>{/if}
								</td>
								<td>{c.version}</td>
								<td class="num">{c.opens}{#if c.writing}<span class="muted small"> ({c.writing} writing)</span>{/if}</td>
								<td class="num">{c.locks}</td>
								<td>
									{#if c.idleSeconds !== null}{idle(c.idleSeconds)}{:else}–{/if}
									{#if c.status && c.status !== 'confirmed'}<span class="warn"> · {c.status}</span>{/if}
									{#if c.callback && c.callback !== 'UP'}<span class="warn" title="The server cannot call this client back, so it cannot recall delegations"> · callback {c.callback.toLowerCase()}</span>{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else if system.nfsClients !== null}
			<p class="muted small">{system.nfsClients === 0 ? 'No NFS clients are connected.' : `${system.nfsClients} NFS client${system.nfsClients === 1 ? ' is' : 's are'} connected; TrueNAS did not list them.`}</p>
		{:else}
			<p class="muted small">TrueNAS did not report its NFS clients.</p>
		{/if}
	</section>

	<section class="panel block" aria-label="SMB clients">
		<h2>SMB clients</h2>
		{#if smb?.clients?.length}
			<p class="muted small">
				{smb.clients.length} session{smb.clients.length === 1 ? '' : 's'} right now, oldest first.{smb.showsUsers ? '' : ' Who is signed in is shown to admins only.'}
			</p>
			<div class="scroll">
				<table>
					<thead>
						<tr><th>Client</th>{#if smb.showsUsers}<th>User</th>{/if}<th>Shares</th><th>Protocol</th><th>Encrypted</th><th>Signed in</th></tr>
					</thead>
					<tbody>
						{#each smb.clients as c (c.id)}
							<tr>
								<td>
									{c.computer ?? c.address ?? 'unknown'}
									{#if c.computer && c.address && c.address !== c.computer}<span class="mono muted rawname">{c.address}</span>{/if}
								</td>
								{#if smb.showsUsers}<td>{c.user ?? '–'}</td>{/if}
								<td>{c.shares.join(', ') || '–'}</td>
								<td>{c.protocol ?? '–'}</td>
								<td>{c.encryption === 'full' ? 'yes' : c.encryption === 'partial' ? 'partly' : 'no'}</td>
								<td title={formatDateTime(c.since)}>{c.since === null ? '–' : formatRelative(c.since)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else if !smbRunning}
			<p class="muted small">SMB is not running.</p>
		{:else if smb?.clients}
			<p class="muted small">No SMB clients are connected.</p>
		{:else}
			<p class="muted small">TrueNAS did not report its SMB clients{smb?.problem ? `: ${smb.problem}` : '.'}</p>
		{/if}
	</section>

	<section class="panel block" aria-label="Updates">
		<h2>Updates</h2>
		{#if system.update}
			<dl>
				<dt>Installed</dt>
				<dd>{system.version ?? '–'}</dd>
				<dt>Update</dt>
				<dd>{#if system.update.newVersion}<strong>{system.update.newVersion}</strong> is available{:else if system.update.error}could not be checked{:else}none: this version is current{/if}</dd>
				<dt>Update train</dt>
				<dd class="mono">{system.update.train ?? '–'}{system.update.profile ? ` · ${system.update.profile}` : ''}</dd>
				<dt>Checks by itself</dt>
				<dd>{system.update.checksAutomatically === null ? '–' : system.update.checksAutomatically ? 'Yes' : 'No'}</dd>
			</dl>
			{#if canWrite && system.update.newVersion && system.update.code === 'NORMAL'}
				{#if !updateAsk}
					<div class="row"><button type="button" onclick={() => ((updateAsk = true), (updateTyped = ''), (updateNote = null))} disabled={busy}>Install {system.update.newVersion}…</button></div>
				{:else}
					<div class="confirm" role="alertdialog" aria-label="Confirm installing the update">
						<p>
							Install <strong>{system.update.newVersion}</strong> on this server? TrueNAS downloads it and installs it into a new boot environment, which can take many minutes. The server <strong>keeps running the current version and is not restarted</strong>: the update takes effect at the next restart, which you do in TrueNAS. A restart stops NFS and SMB for a few minutes, including the cluster's storage.
						</p>
						<label class="field">
							<span class="small">Type the version to confirm.</span>
							<input bind:value={updateTyped} autocomplete="off" spellcheck="false" placeholder={system.update.newVersion} aria-label="Type the version to confirm" />
						</label>
						<div class="row">
							<button type="button" onclick={() => installUpdate(system.update!.newVersion!)} disabled={busy || updateTyped.trim() !== system.update.newVersion}>{busy ? 'Starting…' : 'Install the update'}</button>
							<button type="button" onclick={() => (updateAsk = false)} disabled={busy}>Cancel</button>
						</div>
					</div>
				{/if}
			{:else if system.update.code === 'REBOOT_REQUIRED'}
				<p class="small">An update is installed and waits for a restart. Restart in TrueNAS when it suits: NFS and SMB stop for a few minutes.</p>
			{/if}
			{#if updateNote}<p class="small {updateNote.ok ? 'muted' : 'err'}" role="status">{updateNote.text}</p>{/if}
			<p class="muted small">{canWrite ? 'Remora installs the update TrueNAS offers; it never restarts the server and never changes the update train.' : 'Remora only reads the update status here.'}</p>
		{:else}
			<p class="muted">TrueNAS did not report its update status.</p>
		{/if}
	</section>

	{#if canPower}
		<section class="panel block" aria-label="Power">
			<h2>Power</h2>
			{#if !powerAsk}
				<div class="row">
					<button type="button" onclick={() => openPower('reboot')} disabled={busy}>Restart…</button>
					<button type="button" onclick={() => openPower('shutdown')} disabled={busy}>Shut down…</button>
				</div>
			{:else}
				<div class="confirm" role="alertdialog" aria-label={powerAsk === 'reboot' ? 'Confirm restarting the server' : 'Confirm shutting the server down'}>
					<p>
						{#if powerAsk === 'reboot'}
							Restart <strong>{hostname}</strong>? Every service on it stops for a few minutes. {system.nfsClients !== null ? `${system.nfsClients} NFS client${system.nfsClients === 1 ? ' is' : 's are'} connected now` : 'NFS clients are connected'}, among them the cluster nodes whose storage lives here and Remora's own Files page: they hang until it is back.
						{:else}
							Shut <strong>{hostname}</strong> down? <strong>It stays off until someone switches it on at the machine or through its remote management</strong>: Remora cannot start it again. Everything that uses its storage stops, the cluster nodes and Remora's own Files page included.
						{/if}
					</p>
					<p class="small">TrueNAS lets only a full administrator do this, so give one's login. <strong>It is used for this one request and is never stored, logged or shown again.</strong></p>
					<label class="field"><span class="small">Administrator</span><input bind:value={powerUser} placeholder="truenas_admin" autocomplete="off" spellcheck="false" aria-label="Administrator user name" /></label>
					<label class="field"><span class="small">Password</span><input type="password" bind:value={powerPassword} autocomplete="off" spellcheck="false" aria-label="Administrator password" /></label>
					<label class="field"><span class="small">One-time code <span class="muted">(only with two-factor authentication)</span></span><input bind:value={powerOtp} inputmode="numeric" autocomplete="off" spellcheck="false" maxlength="8" aria-label="One-time code" /></label>
					<label class="field"><span class="small">Type the server's name to confirm.</span><input bind:value={powerTyped} autocomplete="off" spellcheck="false" placeholder={hostname} aria-label="Type the server's name to confirm" /></label>
					<div class="row">
						<button type="button" onclick={sendPower} disabled={busy || !hostname || powerTyped.trim() !== hostname || !powerUser.trim() || !powerPassword}>{busy ? 'Sending…' : powerAsk === 'reboot' ? 'Restart the server' : 'Shut the server down'}</button>
						<button type="button" onclick={() => ((powerAsk = null), (powerPassword = ''), (powerOtp = ''))} disabled={busy}>Cancel</button>
					</div>
				</div>
			{/if}
			{#if powerNote}<p class="small {powerNote.ok ? 'muted' : 'err'}" role="status">{powerNote.text}</p>{/if}
			<p class="muted small">Restart and shut down need a TrueNAS full administrator, which Remora never keeps a key for: the login is asked for each time. Both are audited with the administrator's name, never the password.</p>
		</section>
	{/if}
{/if}

<style>
	.page-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 1rem;
		margin-bottom: 0.8rem;
	}
	.page-head h1 {
		margin: 0;
	}
	.page-head p {
		margin: 0.2rem 0 0;
		max-width: 60ch;
	}
	.actions {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		flex-wrap: wrap;
		justify-content: flex-end;
	}
	.small {
		font-size: 0.8rem;
	}
	button {
		font: inherit;
		padding: 0.4rem 0.8rem;
		border-radius: 6px;
		border: 1px solid var(--border);
		background: var(--panel-2);
		color: var(--text);
		cursor: pointer;
	}
	a.button {
		font: inherit;
		padding: 0.4rem 0.8rem;
		border-radius: 6px;
		border: 1px solid var(--border);
		background: var(--panel-2);
		color: var(--text);
		text-decoration: none;
	}
	a.button:hover {
		border-color: var(--accent, var(--border));
	}
	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.error {
		color: var(--bad);
	}
	.notes {
		list-style: none;
		margin: 0 0 1rem;
		padding: 0.7rem 1rem;
		display: grid;
		gap: 0.3rem;
	}
	.notes .bad {
		color: var(--bad);
	}
	.notes .warn {
		color: var(--warn);
	}
	.block {
		margin-bottom: 1.1rem;
		display: grid;
		gap: 0.7rem;
	}
	.block h2 {
		margin: 0;
	}
	.block p {
		margin: 0;
	}
	.scroll {
		overflow-x: auto;
	}
	table {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.88rem;
	}
	th {
		text-align: left;
		font-weight: 600;
		color: var(--muted);
		font-size: 0.75rem;
		padding: 0.3rem 0.5rem;
		border-bottom: 1px solid var(--border);
		white-space: nowrap;
	}
	td {
		padding: 0.4rem 0.5rem;
		border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
	}
	td.num {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.acts {
		white-space: nowrap;
		text-align: right;
	}
	.acts button {
		padding: 0.2rem 0.6rem;
		font-size: 0.8rem;
	}
	.confirm {
		display: grid;
		gap: 0.6rem;
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 0.8rem 1rem;
	}
	.confirm label {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}
	.confirm .row {
		display: flex;
		gap: 0.5rem;
	}
	.err {
		color: var(--bad);
	}
	th.num {
		text-align: right;
	}
	.warn {
		color: var(--warn);
	}
	.rawname {
		margin-left: 0.4rem;
	}
	dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.3rem 1.2rem;
		margin: 0;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
	}
</style>
