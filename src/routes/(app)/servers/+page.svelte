<script lang="ts">
	import { formatDateTime } from '#lib/format.ts';
	import type { CertificateInfo, ServerCheck, ServerRow, ServersView } from '#lib/servers.ts';
	import { WRITE_SETS, type SetupPlan } from '#lib/server-setup.ts';
	import { postJson } from '#lib/write.ts';

	let view = $state<ServersView | null>(null);
	let loadError = $state<string | null>(null);
	let note = $state<{ ok: boolean; text: string } | null>(null);

	async function load(): Promise<void> {
		try {
			const res = await fetch('/api/servers');
			const body = await res.json();
			if (!res.ok) throw new Error(body?.message ?? `HTTP ${res.status}`);
			view = body as ServersView;
			loadError = null;
		} catch (err) {
			loadError = (err as Error).message;
		}
	}
	$effect(() => {
		void load();
		const timer = setInterval(() => void load(), 10_000);
		return () => clearInterval(timer);
	});

	const connected = (s: ServerRow) => s.state === 'ready' || s.state === 'fixtures';
	const canEdit = $derived(!!view?.configured && !view.problem);

	// --- one form for adding and for editing ---
	interface Form {
		/** The id of the server being edited; null when adding. */
		id: string | null;
		name: string;
		host: string;
		fingerprint: string;
		readKey: string;
		writeKey: string;
		removeWriteKey: boolean;
		hadWriteKey: boolean;
	}
	let form = $state<Form | null>(null);
	let busy = $state(false);
	let error = $state<string | null>(null);
	let check = $state<ServerCheck | null>(null);
	let cert = $state<CertificateInfo | null>(null);
	let saveAnyway = $state(false);
	// adding the main server: the deployment names none, so this one takes that place (its id is `primary`)
	let asMain = $state(false);

	// --- setting Remora up on the new server with an administrator's login. The password is held here only until the request that
	// needs it is done, sent over HTTPS to Remora's server, used once and never stored there. ---
	let mode = $state<'setup' | 'keys'>('setup');
	let adminUser = $state('');
	let adminPassword = $state('');
	let adminOtp = $state('');
	let sets = $state<string[]>(WRITE_SETS.filter((s) => s.default).map((s) => s.id));
	// replacing the keys of a server that is already added: also delete the keys Remora made earlier
	let revokeOld = $state(true);
	let fullAdmin = $state(false);
	interface Preview {
		plan: SetupPlan;
		oldKeys: Array<{ user: string; name: string }>;
		adminUser: string;
		hostname: string | null;
		version: string | null;
	}
	let preview = $state<(Preview & { key: string }) | null>(null);
	// a preview only counts for the host, certificate, login and features it was made for
	const previewKey = $derived(JSON.stringify([form?.id, form?.host.trim(), form?.fingerprint.trim(), adminUser.trim(), sets]));
	const freshPreview = $derived(preview && preview.key === previewKey ? preview : null);
	function toggleSet(id: string): void {
		sets = sets.includes(id) ? sets.filter((x) => x !== id) : [...sets, id];
	}
	function forgetLogin(): void {
		adminPassword = '';
		adminOtp = '';
	}
	function setupBody(f: Form) {
		const admin = { username: adminUser.trim(), password: adminPassword, ...(adminOtp.trim() ? { otp: adminOtp.trim() } : {}) };
		// an existing server is reached with its saved host and certificate, whatever the form says
		return f.id ? { id: f.id, setup: { admin, writeSets: sets, revokeOld, fullAdmin } } : { host: f.host, fingerprint: f.fingerprint, setup: { admin, writeSets: sets, fullAdmin } };
	}
	async function runPreview(): Promise<void> {
		if (!form) return;
		busy = true;
		error = null;
		const key = previewKey;
		const r = await postJson<Preview>('/api/servers', { action: 'setup-preview', ...setupBody(form) });
		busy = false;
		if (r.ok) preview = { ...r.data, key };
		else {
			preview = null;
			error = r.message;
		}
	}

	function openAdd(): void {
		asMain = view?.mainOpen ?? false;
		form = { id: null, name: '', host: '', fingerprint: '', readKey: '', writeKey: '', removeWriteKey: false, hadWriteKey: false };
		mode = 'setup';
		adminUser = '';
		forgetLogin();
		preview = null;
		sets = WRITE_SETS.filter((s) => s.default).map((s) => s.id);
		reset();
	}
	function openEdit(s: ServerRow): void {
		form = { id: s.id, name: s.name, host: s.host, fingerprint: s.fingerprint, readKey: '', writeKey: '', removeWriteKey: false, hadWriteKey: s.hasWriteKey };
		mode = 'keys';
		adminUser = '';
		forgetLogin();
		preview = null;
		revokeOld = true;
		fullAdmin = false;
		// a server that can change things keeps the usual features ticked; a read-only one stays read-only unless some are picked
		sets = s.hasWriteKey ? WRITE_SETS.filter((x) => x.default).map((x) => x.id) : [];
		reset();
	}
	function reset(): void {
		error = null;
		check = null;
		cert = null;
		saveAnyway = false;
		note = null;
		ask = null;
	}
	function close(): void {
		form = null;
		forgetLogin();
		preview = null;
		reset();
	}

	function fields(f: Form): Record<string, unknown> {
		return { host: f.host, fingerprint: f.fingerprint, readKey: f.readKey, writeKey: f.removeWriteKey ? null : f.writeKey, ...(f.id ? { id: f.id } : {}) };
	}

	async function readCert(): Promise<void> {
		if (!form) return;
		busy = true;
		error = null;
		const r = await postJson<CertificateInfo>('/api/servers', { action: 'certificate', host: form.host });
		busy = false;
		if (r.ok) cert = r.data;
		else error = r.message;
	}
	function useCert(): void {
		if (form && cert) form.fingerprint = cert.fingerprint256;
		cert = null;
	}

	async function runCheck(): Promise<void> {
		if (!form) return;
		busy = true;
		error = null;
		check = null;
		const r = await postJson<ServerCheck>('/api/servers', { action: 'check', ...fields(form) });
		busy = false;
		if (r.ok) check = r.data;
		else error = r.message;
	}

	async function save(): Promise<void> {
		if (!form) return;
		busy = true;
		error = null;
		const f = form;
		if (f.id && mode === 'setup') {
			// new keys for a server that is already added, from an administrator's login; the keys never come to the browser
			const r = await postJson<ServersView & { setup?: { created: string[]; revoked: string[]; notRevoked: string[]; warnings: string[] } }>('/api/servers', { action: 'rekey', ...setupBody(f) });
			busy = false;
			forgetLogin();
			if (!r.ok) {
				error = r.message;
				return;
			}
			view = r.data;
			const made = r.data.setup;
			note = { ok: !made?.notRevoked.length, text: `New keys made for ${f.name}, saved, and Remora is reconnecting with them. ${made?.revoked.length ? `Deleted the earlier keys: ${made.revoked.join(', ')}. ` : ''}${made?.notRevoked.length ? `Could not delete ${made.notRevoked.join(', ')}: delete ${made.notRevoked.length === 1 ? 'it' : 'them'} in TrueNAS (Credentials, Users, API keys). ` : ''}${made?.warnings.length ? `${made.warnings.join(' ')} ` : ''}The administrator login was not kept.` };
			form = null;
			preview = null;
			return;
		}
		if (!f.id && mode === 'setup') {
			// add the server and let Remora create its own users and keys on it; the keys never come to the browser
			const r = await postJson<ServersView & { setup?: { created: string[]; warnings: string[]; readUser: string | null; writeUser: string | null } }>('/api/servers', { action: 'add', name: f.name, ...setupBody(f), ...(asMain ? { id: 'primary' } : {}) });
			busy = false;
			forgetLogin();
			if (!r.ok) {
				error = r.message;
				return;
			}
			view = r.data;
			const made = r.data.setup;
			note = { ok: true, text: `Added ${f.name}${asMain ? ' as the main server' : ''}. Remora created ${made?.created.join(', ') || 'nothing new (it was already set up)'}, and is connecting to it.${made?.warnings.length ? ` ${made.warnings.join(' ')}` : ''} The administrator login was not kept.` };
			form = null;
			preview = null;
			return;
		}
		const body = f.id
			? { action: 'update', id: f.id, name: f.name, host: f.host, fingerprint: f.fingerprint, ...(f.readKey ? { readKey: f.readKey } : {}), ...(f.removeWriteKey ? { writeKey: null } : f.writeKey ? { writeKey: f.writeKey } : {}), ...(saveAnyway ? { skipCheck: true } : {}) }
			: { action: 'add', name: f.name, ...(asMain ? { id: 'primary' } : {}), host: f.host, fingerprint: f.fingerprint, readKey: f.readKey, ...(f.writeKey ? { writeKey: f.writeKey } : {}), ...(saveAnyway ? { skipCheck: true } : {}) };
		const r = await postJson<ServersView>('/api/servers', body);
		busy = false;
		if (!r.ok) {
			error = r.message;
			return;
		}
		view = r.data;
		note = { ok: true, text: f.id ? `Saved ${f.name}.` : `Added ${f.name}. Remora is connecting to it.` };
		form = null;
		check = null;
		cert = null;
	}

	// --- removing a server: type its id ---
	let ask = $state<{ id: string; name: string } | null>(null);
	let typed = $state('');
	async function remove(): Promise<void> {
		if (!ask) return;
		busy = true;
		const r = await postJson<ServersView>('/api/servers', { action: 'remove', id: ask.id, confirm: typed });
		busy = false;
		if (r.ok) {
			view = r.data;
			note = { ok: true, text: `Removed ${ask.name}. Nothing was changed on that server.` };
			ask = null;
		} else {
			note = { ok: false, text: r.message };
		}
	}
</script>

<header class="page-head">
	<div>
		<h1>Servers</h1>
		<p class="muted small">The TrueNAS servers Remora is connected to. The main server is the one every address without <code>/s/…</code> shows: it comes from the deployment or, when the deployment names none, is the first one added here. Each has its own read key and, if Remora may make changes there, a separate write key. Keys are kept on Remora's volume and are never shown again.</p>
	</div>
	<div class="actions">
		{#if canEdit}<button type="button" onclick={openAdd} disabled={!!form || (view?.servers.length ?? 0) > (view?.max ?? 20)}>Add a server…</button>{/if}
	</div>
</header>

{#if loadError}<p class="panel error" role="alert">Could not read the servers: {loadError}</p>{/if}
{#if view && !view.configured}
	<p class="panel info" role="status">More servers can't be added on this Remora: <code>REMORA_SERVERS_FILE</code> is not set (it names a file on a persistent volume, such as <code>/data/servers.json</code>).</p>
{:else if view?.problem}
	<p class="panel error" role="alert">{view.problem}</p>
{/if}
{#if note}<p class="small {note.ok ? 'ok-text' : 'err'}" role="status">{note.text}</p>{/if}

{#if view?.mainOpen}
	<p class="panel info" role="status">This Remora has no main server yet: the deployment does not name one. Add one below and it becomes the main server (the one pages show before you pick another).</p>
{/if}
{#if view}
	<div class="panel table-wrap">
		<table>
			<thead>
				<tr><th>Server</th><th>Host</th><th>Connection</th><th>Changes</th><th></th></tr>
			</thead>
			<tbody>
				{#each view.servers.filter((x) => !(view?.mainOpen && x.fromDeployment)) as s (s.id)}
					<tr>
						<td>
							<strong>{s.name}</strong>
							{#if s.fromDeployment}<span class="badge info" title="Set by the deployment (TRUENAS_HOST and the keys beside it)">from the deployment</span>{:else if s.primary}<span class="badge info" title="Every address without /s/… shows this server">main server</span>{/if}
							<div class="muted small mono">{s.id}</div>
						</td>
						<td class="mono">{s.host}{s.version ? ` · TrueNAS ${s.version}` : ''}</td>
						<td>
							<span class="badge {connected(s) ? 'ok' : 'bad'}">{connected(s) ? 'Connected' : s.state === 'backoff' || s.state === 'connecting' ? 'Not connected' : s.state}</span>
							{#if !connected(s) && s.problem}<div class="small err">{s.problem}</div>{/if}
						</td>
						<td>{s.hasWriteKey ? (s.canWrite ? 'allowed' : 'key set, not usable') : 'read-only'}</td>
						<td class="right">
							{#if !s.fromDeployment && canEdit}
								<button type="button" onclick={() => openEdit(s)} disabled={!!form}>Edit…</button>
								<button type="button" onclick={() => ((ask = { id: s.id, name: s.name }), (typed = ''), (note = null))} disabled={!!form}>Remove…</button>
							{/if}
						</td>
					</tr>
					{#if ask?.id === s.id}
						<tr>
							<td colspan="5">
								<div class="confirm" role="alertdialog" aria-label="Confirm removing {s.name}">
									<p>Remove <strong>{s.name}</strong> from Remora? Remora stops reading it and forgets its keys, its history of how full its pools were stays on the volume, and nothing on the server itself is changed. Type <code>{s.id}</code> to confirm.</p>
									<div class="row">
										<input bind:value={typed} aria-label="Type the server's id" autocomplete="off" spellcheck="false" />
										<button type="button" onclick={remove} disabled={busy || typed !== s.id}>{busy ? 'Removing…' : 'Remove it'}</button>
										<button type="button" onclick={() => (ask = null)} disabled={busy}>Cancel</button>
									</div>
								</div>
							</td>
						</tr>
					{/if}
				{/each}
			</tbody>
		</table>
	</div>
{/if}

{#if form}
	<form class="panel form" onsubmit={(e) => (e.preventDefault(), void save())} aria-label={form.id ? `Edit ${form.name}` : 'Add a server'}>
		<h2>{form.id ? `Edit ${form.name}` : 'Add a server'}</h2>
		{#if !form.id && view?.mainOpen}
				<label class="check"><input type="checkbox" bind:checked={asMain} /> <span><strong>Make this the main server</strong> <span class="muted small">the one every page shows before you pick another; it keeps the files and history the main server has always had</span></span></label>
			{/if}
			<div class="grid">
				<label>Name <input bind:value={form.name} placeholder="Office NAS" autocomplete="off" required /></label>
			<label>Host <input bind:value={form.host} placeholder="nas2.example.dk or 10.0.0.5" autocomplete="off" spellcheck="false" required /></label>
		</div>

		<fieldset>
			<legend class="small muted">Certificate</legend>
			<label>SHA-256 fingerprint <input class="mono" bind:value={form.fingerprint} placeholder="empty: the certificate must be from a trusted authority" autocomplete="off" spellcheck="false" /></label>
			<div class="row">
				<button type="button" onclick={readCert} disabled={busy || !form.host.trim()}>Read the certificate from the server…</button>
				<span class="muted small">TrueNAS's own certificate is self-signed, so Remora pins it.</span>
			</div>
			{#if cert}
				<div class="certbox" role="status">
					<p class="small">The server presents this certificate{cert.selfSigned ? ' (self-signed)' : ''}. <strong>Compare the fingerprint with the one in TrueNAS (Credentials → Certificates)</strong> before trusting it:</p>
					<p class="mono small break">{cert.fingerprint256}</p>
					<p class="muted small">{cert.subject} · valid until {cert.validTo}</p>
					<div class="row"><button type="button" onclick={useCert}>It matches: use it</button><button type="button" onclick={() => (cert = null)}>Cancel</button></div>
				</div>
			{/if}
		</fieldset>

		<fieldset class="choice">
			<legend class="small muted">{form.id ? 'API keys' : 'How should Remora get its access?'}</legend>
			{#if form.id}
				<label class="check"><input type="radio" bind:group={mode} value="keys" /> <span><strong>Keep the keys</strong> <span class="muted small">or paste new ones</span></span></label>
				<label class="check"><input type="radio" bind:group={mode} value="setup" /> <span><strong>Make new keys</strong> <span class="muted small">with an administrator's login (for a lost or leaked key)</span></span></label>
			{:else}
				<label class="check"><input type="radio" bind:group={mode} value="setup" /> <span><strong>Set it up for me</strong> <span class="muted small">with an administrator's login on that server (recommended)</span></span></label>
				<label class="check"><input type="radio" bind:group={mode} value="keys" /> <span><strong>I already have API keys</strong></span></label>
			{/if}
		</fieldset>

		{#if mode === 'setup'}
			<fieldset>
				<legend class="small muted">Administrator login</legend>
				{#if form.id}<p class="muted small">Remora logs in once with this to make new API keys for its two users on <strong>{form.host}</strong> (the saved host and certificate are used). What already exists there is not changed. <strong>The login is used for this one request and is never stored, logged or shown again.</strong></p>{:else}<p class="muted small">Remora logs in once with this, creates its own users on the server (<code>remora-reader</code>, and <code>remora-writer</code> if you pick features below) with their groups, privileges and API keys, and logs out again. <strong>The login is used for this one request and is never stored, logged or shown again.</strong> Nothing that already exists on the server is changed or deleted.</p>{/if}
				<div class="grid">
					<label>User name <input bind:value={adminUser} placeholder="truenas_admin" autocomplete="off" spellcheck="false" /></label>
					<label>Password <input type="password" bind:value={adminPassword} autocomplete="off" spellcheck="false" /></label>
					<label><span>One-time code <span class="muted">(only with two-factor authentication)</span></span> <input bind:value={adminOtp} inputmode="numeric" autocomplete="off" spellcheck="false" maxlength="8" /></label>
				</div>
			</fieldset>

			<fieldset>
				<legend class="small muted">What may Remora change on that server?</legend>
				<p class="muted small">{form.id ? 'The read-only user keeps working. Tick the features the write user is for; with none ticked Remora becomes read-only on that server.' : 'The read-only user is always made. Tick the features that should also work; with none ticked Remora stays read-only there.'} You can see exactly what will be done before anything is.</p>
				<p class="muted small">TrueNAS 27 lets a privilege hold only its four predefined roles, so there the write user gets Sharing Admin and/or Replication Admin. Features marked "not on TrueNAS 27" stay read-only there unless you tick Full Admin below; the preview says what applies to the server you are setting up.</p>
				<label class="check top"><input type="checkbox" bind:checked={fullAdmin} /> <span>TrueNAS 27 and later: give the write user Full Admin <span class="warn-text small"> ⚠ This makes every ticked feature work, but the write key can then do anything in TrueNAS. Only Remora's own list of allowed methods (and the audit log) limits it. Ignored on older TrueNAS, where the roles of the ticked features are used.</span></span></label>
				{#each WRITE_SETS as s (s.id)}
					<label class="check top"><input type="checkbox" checked={sets.includes(s.id)} onchange={() => toggleSet(s.id)} /> <span>{s.label}{#if !s.predefined}<span class="muted small"> (not on TrueNAS 27)</span>{:else if s.predefined.lacks}<span class="muted small"> (on TrueNAS 27 not {s.predefined.lacks.split(' (')[0]})</span>{/if}{#if s.caution}<span class="warn-text small"> ⚠ {s.caution}</span>{/if}</span></label>
				{/each}
				{#if form.id}<label class="check top"><input type="checkbox" bind:checked={revokeOld} /> <span>Afterwards delete the API keys Remora made earlier for these two users on that server <span class="muted small">(only keys named like <code>remora-reader-…</code> or <code>remora-writer-…</code>; a key you made by hand is never touched)</span></span></label>{/if}
			</fieldset>

			{#if freshPreview}
				<div class="check-result {freshPreview.plan.ok ? 'ok' : 'bad'}" role="status" aria-label="What would be created">
					<p><strong>Logged in as {freshPreview.adminUser}</strong> on {freshPreview.hostname ?? form.host}{freshPreview.version ? `, TrueNAS ${freshPreview.version}` : ''}. {freshPreview.plan.ok ? 'This is what Remora would do:' : 'Remora cannot set this server up:'}</p>
					<ul class="steps">
						{#each freshPreview.plan.steps as st (st.who + st.kind + st.name)}
							<li class={st.action}><span class="badge {st.action === 'create' ? 'ok' : st.action === 'reuse' ? 'info' : 'bad'}">{st.action === 'create' ? 'create' : st.action === 'reuse' ? 'already there' : 'blocked'}</span> {st.detail}</li>
						{/each}
					</ul>
					{#each freshPreview.plan.warnings as w (w)}<p class="warn-text small">⚠ {w}</p>{/each}
					{#if form.id}
						{#if freshPreview.oldKeys.length}
							<p class="small">{revokeOld ? 'These earlier Remora keys on that server are deleted once the new ones are saved:' : 'These earlier Remora keys on that server stay valid (delete them in TrueNAS if you no longer need them):'} <span class="mono">{freshPreview.oldKeys.map((k) => k.name).join(', ')}</span></p>
						{:else}
							<p class="muted small">No earlier keys made by Remora were found on that server.</p>
						{/if}
					{/if}
				</div>
			{/if}
		{:else}
		<fieldset>
			<legend class="small muted">API keys</legend>
			<p class="muted small">Create a TrueNAS user that holds only the <em>Read-Only Administrator</em> role and an API key for it; Remora checks the key when you press "Check connection".</p>
			<label>Read key <input type="password" bind:value={form.readKey} autocomplete="off" spellcheck="false" placeholder={form.id ? 'leave empty to keep the current key' : 'required'} /></label>
			<label><span>Write key <span class="muted">(optional: only if Remora should make changes on this server)</span></span>
				<input type="password" bind:value={form.writeKey} autocomplete="off" spellcheck="false" placeholder={form.hadWriteKey ? 'leave empty to keep the current key' : 'empty: Remora stays read-only here'} disabled={form.removeWriteKey} />
			</label>
			{#if form.id && form.hadWriteKey}<label class="check"><input type="checkbox" bind:checked={form.removeWriteKey} /> Remove the write key (Remora becomes read-only on this server)</label>{/if}
		</fieldset>
		{/if}

		{#if check}
			<div class="check-result {check.ok ? 'ok' : 'bad'}" role="status">
				{#if check.ok}
					<p><strong>Connected.</strong> {check.hostname ?? form.host}{check.version ? `, TrueNAS ${check.version}` : ''}. Read key: user <code>{check.read?.user}</code>{check.write ? `, write key: user <code>${check.write.user}</code>` : ''}.</p>
				{:else}
					<p><strong>Not usable:</strong> {check.problem}</p>
				{/if}
				{#each check.warnings as w (w)}<p class="warn-text small">⚠ {w}</p>{/each}
			</div>
		{/if}
		{#if error}<p class="err small" role="alert">{error}</p>{/if}
		{#if error?.includes('Save anyway')}<label class="check"><input type="checkbox" bind:checked={saveAnyway} /> Save anyway (keep it even though it can't be reached now)</label>{/if}

		<div class="buttons">
			<button type="button" onclick={close} disabled={busy}>Cancel</button>
			{#if mode === 'setup'}
				<button type="button" onclick={runPreview} disabled={busy || !form.host.trim() || !adminUser.trim() || !adminPassword}>{busy ? 'Working…' : form.id ? 'Show what would be done' : 'Show what would be created'}</button>
				<button type="submit" disabled={busy || !form.name.trim() || !form.host.trim() || !freshPreview?.plan.ok || !adminPassword}>{busy ? 'Working…' : form.id ? 'Make new keys' : 'Create the users and add the server'}</button>
			{:else}
				<button type="button" onclick={runCheck} disabled={busy || !form.host.trim() || (!form.id && !form.readKey)}>{busy ? 'Working…' : 'Check connection'}</button>
				<button type="submit" disabled={busy || !form.name.trim() || !form.host.trim() || (!form.id && !form.readKey)}>{busy ? 'Saving…' : form.id ? 'Save' : 'Add server'}</button>
			{/if}
		</div>
	</form>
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
		max-width: 64ch;
	}
	.actions {
		display: flex;
		gap: 0.6rem;
	}
	.small {
		font-size: 0.82rem;
	}
	.table-wrap {
		overflow-x: auto;
		padding: 0;
	}
	table {
		width: 100%;
		border-collapse: collapse;
	}
	th,
	td {
		text-align: left;
		padding: 0.55rem 0.8rem;
		border-bottom: 1px solid var(--border);
		vertical-align: top;
	}
	tr:last-child td {
		border-bottom: none;
	}
	th {
		font-size: 0.75rem;
		color: var(--muted);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.right {
		text-align: right;
		white-space: nowrap;
	}
	.form {
		display: grid;
		gap: 0.9rem;
		margin-top: 1rem;
		max-width: 46rem;
	}
	.form h2 {
		margin: 0;
		font-size: 1.1rem;
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
		gap: 0.8rem;
	}
	label {
		display: grid;
		gap: 0.25rem;
		font-size: 0.9rem;
	}
	label.check {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}
	fieldset {
		border: 1px solid var(--border);
		border-radius: 6px;
		margin: 0;
		padding: 0.6rem 0.8rem 0.8rem;
		display: grid;
		gap: 0.6rem;
	}
	p {
		margin: 0;
	}
	.row {
		display: flex;
		gap: 0.6rem;
		align-items: center;
		flex-wrap: wrap;
	}
	.buttons {
		display: flex;
		gap: 0.6rem;
		justify-content: flex-end;
		flex-wrap: wrap;
	}
	.certbox,
	.check-result,
	.confirm {
		border: 1px solid var(--border);
		border-radius: 6px;
		background: var(--panel-2);
		padding: 0.6rem 0.8rem;
		display: grid;
		gap: 0.4rem;
	}
	.check-result.ok {
		border-color: var(--ok, #2f9e44);
	}
	.check-result.bad {
		border-color: var(--bad);
	}
	.choice {
		display: flex;
		gap: 1.2rem;
		flex-wrap: wrap;
	}
	label.check.top {
		align-items: flex-start;
	}
	.steps {
		margin: 0;
		padding: 0;
		list-style: none;
		display: grid;
		gap: 0.3rem;
		font-size: 0.9rem;
	}
	.break {
		word-break: break-all;
	}
	.err {
		color: var(--bad);
	}
	.ok-text {
		color: var(--ok, #2f9e44);
	}
	.warn-text {
		color: var(--warn);
	}
	.info {
		margin: 0 0 0.8rem;
	}
</style>
