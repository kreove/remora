<script lang="ts">
	import { formatDateTime } from '#lib/format.ts';
	import type { CertificateInfo, ServerCheck, ServerRow, ServersView } from '#lib/servers.ts';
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

	function openAdd(): void {
		form = { id: null, name: '', host: '', fingerprint: '', readKey: '', writeKey: '', removeWriteKey: false, hadWriteKey: false };
		reset();
	}
	function openEdit(s: ServerRow): void {
		form = { id: s.id, name: s.name, host: s.host, fingerprint: s.fingerprint, readKey: '', writeKey: '', removeWriteKey: false, hadWriteKey: s.hasWriteKey };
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
		const body = f.id
			? { action: 'update', id: f.id, name: f.name, host: f.host, fingerprint: f.fingerprint, ...(f.readKey ? { readKey: f.readKey } : {}), ...(f.removeWriteKey ? { writeKey: null } : f.writeKey ? { writeKey: f.writeKey } : {}), ...(saveAnyway ? { skipCheck: true } : {}) }
			: { action: 'add', name: f.name, host: f.host, fingerprint: f.fingerprint, readKey: f.readKey, ...(f.writeKey ? { writeKey: f.writeKey } : {}), ...(saveAnyway ? { skipCheck: true } : {}) };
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
		<p class="muted small">The TrueNAS servers Remora is connected to. The first one comes from the deployment; others are added here. Each has its own read key and, if Remora may make changes there, a separate write key. Keys are kept on Remora's volume and are never shown again.</p>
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

{#if view}
	<div class="panel table-wrap">
		<table>
			<thead>
				<tr><th>Server</th><th>Host</th><th>Connection</th><th>Changes</th><th></th></tr>
			</thead>
			<tbody>
				{#each view.servers as s (s.id)}
					<tr>
						<td>
							<strong>{s.name}</strong>
							{#if s.primary}<span class="badge info" title="Set by the deployment (TRUENAS_HOST and the keys beside it)">from the deployment</span>{/if}
							<div class="muted small mono">{s.id}</div>
						</td>
						<td class="mono">{s.host}{s.version ? ` · TrueNAS ${s.version}` : ''}</td>
						<td>
							<span class="badge {connected(s) ? 'ok' : 'bad'}">{connected(s) ? 'Connected' : s.state === 'backoff' || s.state === 'connecting' ? 'Not connected' : s.state}</span>
							{#if !connected(s) && s.problem}<div class="small err">{s.problem}</div>{/if}
						</td>
						<td>{s.hasWriteKey ? (s.canWrite ? 'allowed' : 'key set, not usable') : 'read-only'}</td>
						<td class="right">
							{#if !s.primary && canEdit}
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

		<fieldset>
			<legend class="small muted">API keys</legend>
			<p class="muted small">Create a TrueNAS user that holds only the <em>Read-Only Administrator</em> role and an API key for it; Remora checks the key when you press "Check connection".</p>
			<label>Read key <input type="password" bind:value={form.readKey} autocomplete="off" spellcheck="false" placeholder={form.id ? 'leave empty to keep the current key' : 'required'} /></label>
			<label>Write key <span class="muted">(optional: only if Remora should make changes on this server)</span>
				<input type="password" bind:value={form.writeKey} autocomplete="off" spellcheck="false" placeholder={form.hadWriteKey ? 'leave empty to keep the current key' : 'empty: Remora stays read-only here'} disabled={form.removeWriteKey} />
			</label>
			{#if form.id && form.hadWriteKey}<label class="check"><input type="checkbox" bind:checked={form.removeWriteKey} /> Remove the write key (Remora becomes read-only on this server)</label>{/if}
		</fieldset>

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
			<button type="button" onclick={runCheck} disabled={busy || !form.host.trim() || (!form.id && !form.readKey)}>{busy ? 'Working…' : 'Check connection'}</button>
			<button type="submit" disabled={busy || !form.name.trim() || !form.host.trim() || (!form.id && !form.readKey)}>{busy ? 'Saving…' : form.id ? 'Save' : 'Add server'}</button>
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
