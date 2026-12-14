<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import BucketForm from '#lib/components/s3/BucketForm.svelte';
	import KeyForm from '#lib/components/s3/KeyForm.svelte';
	import SettingsForm from '#lib/components/s3/SettingsForm.svelte';
	import { formatDateTime, formatRelative } from '#lib/format.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import { accessLabel, listenersOf, type S3Bucket, type S3Choices, type S3Grant, type S3Key } from '#lib/s3.ts';
	import { getViewer } from '#lib/viewer.ts';
	import { postJson } from '#lib/write.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let loading = $state(false);
	const s3 = $derived(data.s3);

	const live = getLive();
	const viewer = getViewer();
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);

	async function refresh(): Promise<void> {
		loading = true;
		try {
			await invalidateAll();
		} finally {
			loading = false;
		}
	}

	let note = $state<{ ok: boolean; text: string } | null>(null);
	let busy = $state(false);

	/** A new or rotated secret: held here only, until it is closed or the page is left. */
	let secret = $state<{ name: string; accessKey: string; secret: string } | null>(null);
	let copied = $state('');
	async function copy(what: string, value: string): Promise<void> {
		try {
			await navigator.clipboard.writeText(value);
			copied = `${what} copied.`;
		} catch {
			copied = 'Could not copy: select the text and copy it.';
		}
	}

	// --- the form that is open, if any (one at a time) ---
	type Edit = { kind: 'bucket'; bucket: S3Bucket | null } | { kind: 'key'; key: S3Key | null } | { kind: 'settings' };
	let edit = $state<Edit | null>(null);
	let choices = $state<S3Choices | null>(null);

	async function loadChoices(): Promise<void> {
		choices = null;
		try {
			const res = await fetch('/api/s3/choices');
			if (res.ok) choices = (await res.json()) as S3Choices;
			else note = { ok: false, text: (await res.json().catch(() => null))?.message ?? `Could not read the choices (HTTP ${res.status}).` };
		} catch (err) {
			note = { ok: false, text: `Could not read the choices: ${(err as Error).message}` };
		}
	}
	function open(e: Edit): void {
		pending = null;
		serviceAsk = null;
		note = null;
		edit = e;
		void loadChoices();
	}
	async function done(message: string, made?: { name: string; accessKey: string; secret: string }): Promise<void> {
		edit = null;
		note = { ok: true, text: message };
		if (made) {
			copied = '';
			secret = made;
		}
		await refresh();
	}

	// --- a removal, a switch-off or a rotation: a confirmation first (the name typed where access or a secret is lost) ---
	interface Pending {
		title: string;
		body: string;
		type: string | null;
		button: string;
		send: () => Promise<void>;
	}
	let pending = $state<Pending | null>(null);
	let typed = $state('');

	function ask(p: Pending): void {
		edit = null;
		serviceAsk = null;
		note = null;
		typed = '';
		pending = p;
	}
	async function confirmPending(): Promise<void> {
		if (!pending) return;
		busy = true;
		await pending.send();
		busy = false;
		pending = null;
		await refresh();
	}
	async function post(body: Record<string, unknown>, okText: string): Promise<{ accessKey?: string; secret?: string } | null> {
		const r = await postJson<{ accessKey?: string; secret?: string }>('/api/s3', body);
		note = r.ok ? { ok: true, text: okText } : { ok: false, text: r.message };
		return r.ok ? r.data : null;
	}
	async function direct(body: Record<string, unknown>, okText: string): Promise<void> {
		busy = true;
		note = null;
		await post(body, okText);
		busy = false;
		await refresh();
	}

	function toggleBucket(b: S3Bucket): void {
		if (!b.enabled) return void direct({ action: 'bucket-update', id: b.id, enabled: true }, `Bucket ${b.name} switched on.`);
		ask({
			title: `Switch bucket ${b.name} off`,
			body: `Clients can no longer reach ${b.name} until it is switched on again. Nothing is deleted.`,
			type: null,
			button: 'Switch off',
			send: async () => void (await post({ action: 'bucket-update', id: b.id, enabled: false }, `Bucket ${b.name} switched off.`))
		});
	}
	function removeBucket(b: S3Bucket): void {
		ask({
			title: `Remove bucket ${b.name}`,
			body: `${b.name} stops being served. The dataset ${b.dataset} and every object in it are kept. TrueNAS can register it again (Remora can't).`,
			type: b.name,
			button: 'Remove bucket',
			send: async () => void (await post({ action: 'bucket-delete', id: b.id, confirm: typed.trim() }, `Bucket ${b.name} removed. Its dataset is kept.`))
		});
	}
	function toggleKey(k: S3Key): void {
		if (!k.enabled) return void direct({ action: 'key-update', id: k.id, enabled: true }, `Key ${k.name} switched on.`);
		ask({
			title: `Switch key ${k.name} off`,
			body: `Anything that signs in with ${k.name} is refused until it is switched on again.`,
			type: null,
			button: 'Switch off',
			send: async () => void (await post({ action: 'key-update', id: k.id, enabled: false }, `Key ${k.name} switched off.`))
		});
	}
	function rotateKey(k: S3Key): void {
		ask({
			title: `Make a new secret for ${k.name}`,
			body: `The old secret stops working at once: everything that uses this key needs the new one. The access key id stays the same.`,
			type: k.name,
			button: 'Make new secret',
			send: async () => {
				const r = await post({ action: 'key-rotate', id: k.id, confirm: typed.trim() }, `New secret made for ${k.name}.`);
				if (r) {
					copied = '';
					secret = { name: k.name, accessKey: r.accessKey ?? k.accessKey, secret: r.secret ?? '' };
				}
			}
		});
	}
	function deleteKey(k: S3Key): void {
		ask({
			title: `Delete key ${k.name}`,
			body: `Anything that signs in with ${k.name} is refused from now on. This can't be undone.`,
			type: k.name,
			button: 'Delete key',
			send: async () => void (await post({ action: 'key-delete', id: k.id, confirm: typed.trim() }, `Key ${k.name} deleted.`))
		});
	}

	// --- the service: the same controls as the System page, here beside what they affect ---
	let serviceAsk = $state<'start' | 'stop' | 'restart' | null>(null);
	let serviceTyped = $state('');
	const running = $derived(s3?.service?.state === 'RUNNING');

	function askService(action: 'start' | 'stop' | 'restart'): void {
		edit = null;
		pending = null;
		note = null;
		serviceTyped = '';
		serviceAsk = action;
	}
	async function sendService(): Promise<void> {
		if (!serviceAsk) return;
		busy = true;
		const action = serviceAsk;
		const r = await postJson('/api/system/service', { service: 's3', action, confirm: serviceTyped.trim() });
		busy = false;
		serviceAsk = null;
		note = r.ok ? { ok: true, text: `S3 ${action === 'start' ? 'started' : action === 'stop' ? 'stopped' : 'restarted'}.` } : { ok: false, text: r.message };
		await refresh();
	}
	async function setBoot(enable: boolean): Promise<void> {
		busy = true;
		note = null;
		const r = await postJson('/api/system/service-boot', { service: 's3', enable });
		busy = false;
		note = r.ok ? { ok: true, text: enable ? 'S3 will start at boot.' : 'S3 will no longer start at boot.' } : { ok: false, text: r.message };
		await refresh();
	}

	const who = (g: S3Grant) => (g.type === 'EVERYONE' ? 'Everyone' : `${g.type === 'GROUP' ? 'group ' : ''}${g.name || `id ${g.xid}`}`);
	const keyTone = (status: string) => (status === 'ENABLED' ? 'ok' : status === 'DISABLED' ? 'warn' : 'bad');
	const STATUS: Record<string, string> = { ENABLED: 'on', DISABLED: 'off', EXPIRED: 'expired', USER_MISSING: 'account gone', SECRET_LOST: 'secret lost' };
</script>

<header class="page-head">
	<div>
		<h1>S3</h1>
		<p class="muted small">TrueNAS's own S3 object storage: the buckets (each one a dataset), who may use them, the access keys clients sign in with, and where the service listens. Read from the server; admins can change it.</p>
	</div>
	<div class="actions">
		{#if s3}<span class="muted small" title={formatDateTime(s3.readAt)}>Read {formatRelative(s3.readAt)}</span>{/if}
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

{#if data.problem}
	<p class="panel error" role="alert">Could not read S3: {data.problem}</p>
{/if}

{#if s3}
	{#each s3.problems as p (p)}<p class="panel error" role="alert">{p}</p>{/each}

	{#if s3.notes.length}
		<ul class="panel notes" aria-label="Worth a look">
			{#each s3.notes as n (n.text)}<li class={n.tone}>{n.text}</li>{/each}
		</ul>
	{/if}

	{#if note}<p class="panel {note.ok ? 'okmsg' : 'error'}" role="status">{note.text}</p>{/if}

	{#if secret}
		<section class="panel confirm" aria-label="New secret">
			<h3>Secret for {secret.name}</h3>
			<p><strong>Copy it now.</strong> Remora does not keep it, and TrueNAS will not show it again.</p>
			<div class="row"><span class="muted small lbl">Access key id</span><code>{secret.accessKey}</code><button type="button" onclick={() => copy('Access key id', secret!.accessKey)}>Copy</button></div>
			<div class="row"><span class="muted small lbl">Secret access key</span><code class="wrap">{secret.secret}</code><button type="button" onclick={() => copy('Secret', secret!.secret)}>Copy</button></div>
			{#if copied}<p class="muted small" role="status">{copied}</p>{/if}
			<div class="row"><button type="button" onclick={() => (secret = null)}>I have saved it</button></div>
		</section>
	{/if}

	<section class="panel block" aria-label="Service">
		<h2>Service</h2>
		{#if s3.service}
			<div class="row">
				<span class="badge {running ? 'ok' : 'bad'}">{running ? 'Running' : s3.service.state === 'STOPPED' ? 'Stopped' : s3.service.state}</span>
				<span class="muted small">Starts at boot: {s3.service.enabled ? 'yes' : 'no'}</span>
				{#if canWrite}
					<span class="spacer"></span>
					{#if running}
						<button type="button" onclick={() => askService('restart')} disabled={busy}>Restart…</button>
						<button type="button" onclick={() => askService('stop')} disabled={busy}>Stop…</button>
					{:else}
						<button type="button" onclick={() => askService('start')} disabled={busy}>Start…</button>
					{/if}
					<button type="button" onclick={() => void setBoot(!s3.service!.enabled)} disabled={busy}>{s3.service.enabled ? 'Do not start at boot' : 'Start at boot'}</button>
				{/if}
			</div>
			{#if serviceAsk}
				<div class="confirm" role="alertdialog" aria-label="Confirm">
					{#if serviceAsk === 'start'}
						<p>Start the S3 service? The buckets become reachable over the network.</p>
					{:else}
						<p>{serviceAsk === 'stop' ? 'Stop' : 'Restart'} the S3 service? <strong>Transfers in progress are cut off</strong>{serviceAsk === 'restart' ? '; clients can retry in a moment.' : ', and no bucket is served until it is started again.'}</p>
						<label>Type <code>s3</code> to confirm <input class="mono" bind:value={serviceTyped} autocomplete="off" spellcheck="false" aria-label="Service name" /></label>
					{/if}
					<div class="row">
						<button type="button" onclick={sendService} disabled={busy || (serviceAsk !== 'start' && serviceTyped.trim() !== 's3')}>{busy ? 'Working…' : serviceAsk === 'start' ? 'Start' : serviceAsk === 'stop' ? 'Stop' : 'Restart'}</button>
						<button type="button" onclick={() => (serviceAsk = null)} disabled={busy}>Cancel</button>
					</div>
				</div>
			{/if}
		{:else}
			<p class="muted">TrueNAS lists no S3 service.</p>
		{/if}
	</section>

	{#if pending}
		<div class="panel confirm" role="alertdialog" aria-label={pending.title}>
			<h3>{pending.title}</h3>
			<p>{pending.body}</p>
			{#if pending.type}<label>Type <code>{pending.type}</code> to confirm <input class="mono" bind:value={typed} autocomplete="off" spellcheck="false" aria-label="Name to confirm" /></label>{/if}
			<div class="row">
				<button type="button" onclick={confirmPending} disabled={busy || (pending.type !== null && typed.trim() !== pending.type)}>{busy ? 'Working…' : pending.button}</button>
				<button type="button" onclick={() => (pending = null)} disabled={busy}>Cancel</button>
			</div>
		</div>
	{/if}

	{#if edit}
		<section class="panel block" aria-label="Edit">
			{#if edit.kind === 'bucket'}<BucketForm {s3} {choices} bucket={edit.bucket} onclose={() => (edit = null)} ondone={done} />
			{:else if edit.kind === 'key'}<KeyForm {s3} {choices} accessKey={edit.key} onclose={() => (edit = null)} ondone={done} />
			{:else if edit.kind === 'settings'}<SettingsForm {s3} {choices} onclose={() => (edit = null)} ondone={done} />
			{/if}
		</section>
	{/if}

	<section class="panel block" aria-label="Buckets">
		<div class="head"><h2>Buckets</h2>{#if canWrite}<button type="button" onclick={() => open({ kind: 'bucket', bucket: null })} disabled={busy}>New bucket…</button>{/if}</div>
		{#if s3.buckets.length}
			<div class="scroll">
				<table>
					<thead><tr><th>Bucket</th><th>Dataset</th><th>Owner</th><th>Access</th><th>State</th>{#if canWrite}<th></th>{/if}</tr></thead>
					<tbody>
						{#each s3.buckets as b (b.id)}
							<tr>
								<td><strong>{b.name}</strong>{#if b.layout === 'DATASET'} <span class="badge">read-only</span>{/if}{#if b.versioning !== 'OFF'} <span class="badge">versioning {b.versioning.toLowerCase()}</span>{/if}{#if b.objectLock} <span class="badge">object lock</span>{/if}</td>
								<td class="mono small">{b.dataset}</td>
								<td class="small">{b.owner}</td>
								<td class="small">{#each b.grants as g, i (i)}<div>{who(g)} <span class="muted">{accessLabel(g.access).toLowerCase()}</span></div>{:else}<span class="muted">owner only</span>{/each}</td>
								<td><span class="badge {b.enabled ? 'ok' : 'warn'}">{b.enabled ? 'on' : 'off'}</span>{#if b.locked} <span class="badge bad">locked</span>{/if}</td>
								{#if canWrite}
									<td class="acts">
										<button type="button" onclick={() => open({ kind: 'bucket', bucket: b })} disabled={busy}>Edit…</button>
										<button type="button" onclick={() => toggleBucket(b)} disabled={busy}>{b.enabled ? 'Switch off…' : 'Switch on'}</button>
										<button type="button" onclick={() => removeBucket(b)} disabled={busy}>Remove…</button>
									</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else}
			<p class="muted">No buckets yet.</p>
		{/if}
	</section>

	<section class="panel block" aria-label="Access keys">
		<div class="head"><h2>Access keys</h2>{#if canWrite}<button type="button" onclick={() => open({ kind: 'key', key: null })} disabled={busy}>New key…</button>{/if}</div>
		<p class="muted small">A client signs in with a key id and its secret. The secret is shown only when a key is made or renewed.</p>
		{#if s3.keys.length}
			<div class="scroll">
				<table>
					<thead><tr><th>Key</th><th>Account</th><th>State</th><th>Expires</th><th>Last used</th>{#if canWrite}<th></th>{/if}</tr></thead>
					<tbody>
						{#each s3.keys as k (k.id)}
							<tr>
								<td><strong>{k.name}</strong>{#if k.manageBuckets} <span class="badge warn">manages buckets</span>{/if}<div class="mono muted small">{k.accessKey}</div></td>
								<td class="small">{k.username ?? '–'}</td>
								<td><span class="badge {keyTone(k.status)}">{STATUS[k.status] ?? k.status.toLowerCase()}</span></td>
								<td class="small">{k.expiresAt ? formatDateTime(k.expiresAt) : 'never'}</td>
								<td class="small">{k.lastUsedAt ? formatRelative(k.lastUsedAt) : 'not yet'}</td>
								{#if canWrite}
									<td class="acts">
										<button type="button" onclick={() => open({ kind: 'key', key: k })} disabled={busy}>Edit…</button>
										<button type="button" onclick={() => toggleKey(k)} disabled={busy}>{k.enabled ? 'Switch off…' : 'Switch on'}</button>
										<button type="button" onclick={() => rotateKey(k)} disabled={busy}>New secret…</button>
										<button type="button" onclick={() => deleteKey(k)} disabled={busy}>Delete…</button>
									</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else}
			<p class="muted">No access keys yet.</p>
		{/if}
	</section>

	{#if s3.settings}
		<section class="panel block" aria-label="Service settings">
			<div class="head"><h2>Service settings</h2>{#if canWrite}<button type="button" onclick={() => open({ kind: 'settings' })} disabled={busy}>Change…</button>{/if}</div>
			<dl>
				<dt>Listens on</dt>
				<dd>{#each listenersOf(s3.settings) as l (`${l.address}:${l.port}`)}<div><span class="mono">{l.address === '0.0.0.0' ? 'all addresses' : l.address}, port {l.port}</span> <span class="badge {l.tls ? 'ok' : 'warn'}">{l.tls ? 'TLS' : 'plain HTTP'}</span></div>{/each}</dd>
				<dt>Region</dt>
				<dd>{s3.settings.region || 'any'}</dd>
				<dt>Buckets made by clients</dt>
				<dd>{#if s3.settings.managedRoot}<span class="mono">{s3.settings.managedRoot}</span>{:else}<span class="muted">not allowed (no root dataset set in TrueNAS)</span>{/if}</dd>
				{#if s3.settings.globalGrants.length}
					<dt>Grants on every bucket</dt>
					<dd>{#each s3.settings.globalGrants as g, i (i)}<div>{who(g)} <span class="muted">{accessLabel(g.access).toLowerCase()}</span></div>{/each}</dd>
				{/if}
			</dl>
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
		max-width: 64ch;
	}
	.actions,
	.row {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		flex-wrap: wrap;
	}
	.actions {
		justify-content: flex-end;
	}
	.spacer {
		flex: 1;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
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
	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.error {
		color: var(--bad);
	}
	.okmsg {
		color: var(--ok, var(--text));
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
	.block h2,
	.block p,
	dl,
	dd {
		margin: 0;
	}
	dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.4rem 1rem;
		font-size: 0.88rem;
	}
	dt {
		color: var(--muted);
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
		vertical-align: top;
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
		margin-bottom: 1.1rem;
	}
	.confirm h3,
	.confirm p {
		margin: 0;
	}
	.confirm label {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}
	.lbl {
		min-width: 9rem;
	}
	.wrap {
		overflow-wrap: anywhere;
		min-width: 0;
	}
</style>
