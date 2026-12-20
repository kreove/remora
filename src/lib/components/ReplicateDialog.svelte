<script lang="ts">
	import { encryptionFormProblem, targetNameProblem, RHYTHM_LABELS, SNAPSHOT_RHYTHMS, type SnapshotRhythm } from '#lib/replicate.ts';
	import ReplicationEncryptionFields from './ReplicationEncryptionFields.svelte';
	import { postJson } from '#lib/write.ts';

	interface TargetServer {
		id: string;
		name: string;
		hostname: string | null;
		/** Whether Remora is connected to it right now. */
		connected: boolean;
		/** The saved certificate is pinned (self-signed): TrueNAS cannot check it for the SSH setup. */
		pinned: boolean;
	}

	interface Props {
		/** Where the dialog was opened from; a dataset may be given to fill the form. */
		sourceName: string;
		targets: TargetServer[];
		ondone: () => void;
		onclose: () => void;
	}

	let { sourceName, targets, ondone, onclose }: Props = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let datasets = $state<string[]>([]);
	// svelte-ignore state_referenced_locally
	let target = $state(targets.find((t) => t.connected)?.id ?? targets[0]?.id ?? '');
	let source = $state('');
	let targetDataset = $state('');
	let recursive = $state(false);
	let rhythm = $state<SnapshotRhythm>('daily');
	let runNow = $state(true);
	let acceptCert = $state(false);
	let typed = $state('');
	let username = $state('root');
	let password = $state('');
	let otp = $state('');
	let encrypt = $state(false);
	let passphrase = $state('');
	let passphraseAgain = $state('');
	let noRecovery = $state(false);
	let busy = $state(false);
	let message = $state<string | null>(null);
	let done = $state<{ text: string; warning: string | null } | null>(null);

	const chosen = $derived(targets.find((t) => t.id === target) ?? null);
	const nameProblem = $derived(targetDataset.trim() ? targetNameProblem(targetDataset) : null);
	const problem = $derived.by(() => {
		if (!chosen) return 'Pick the server to replicate to.';
		if (!chosen.connected) return 'Remora is not connected to that server right now.';
		if (!source.trim().includes('/')) return 'Pick a dataset below a pool to replicate.';
		if (!targetDataset.trim()) return 'Give the new dataset to replicate into on the other server.';
		if (nameProblem) return nameProblem;
		if (password && !username.trim()) return `Type the administrator's user name too.`;
		if (chosen.pinned && !acceptCert) return 'Tick the box about the certificate.';
		const enc = encryptionFormProblem({ enabled: encrypt, passphrase, again: passphraseAgain, accepted: noRecovery });
		if (enc) return enc;
		if (typed !== targetDataset.trim()) return `type ${targetDataset.trim()} to confirm`;
		return null;
	});

	async function loadDatasets() {
		try {
			const res = await fetch('/api/datasets?limit=500');
			const body = (await res.json()) as { rows?: Array<{ name: string; type?: string }> };
			datasets = (body.rows ?? []).filter((d) => d.name.includes('/') && (!d.type || d.type === 'FILESYSTEM')).map((d) => d.name);
		} catch {
			datasets = [];
		}
	}

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		message = null;
		busy = true;
		const result = await postJson<{ connection: { created: boolean }; snapshotTask: { created: boolean }; replicationId: number; jobId: number | null; warning: string | null }>('/api/replication/replicate', {
			target,
			sourceDataset: source.trim(),
			targetDataset: targetDataset.trim(),
			recursive,
			rhythm,
			runNow,
			...(chosen?.pinned ? { acceptUnverifiedCertificate: acceptCert } : {}),
			confirm: typed,
			...(encrypt ? { encryption: { passphrase, acceptNoRecovery: noRecovery } } : {}),
			...(password ? { admin: { username: username.trim(), password, ...(otp.trim() ? { otp: otp.trim() } : {}) } } : {})
		});
		busy = false;
		// The login and the passphrase are not kept past the request, here either.
		password = '';
		otp = '';
		passphrase = '';
		passphraseAgain = '';
		if (!result.ok) {
			message = result.message;
			return;
		}
		const r = result.data;
		done = {
			text: `${r.connection.created ? 'Made the SSH connection, ' : 'Used the existing SSH connection, '}${r.snapshotTask.created ? 'a snapshot task' : 'the existing snapshot task'} and replication task ${r.replicationId}${r.jobId !== null ? '; the first copy is running (job ' + r.jobId + ')' : ''}.`,
			warning: r.warning
		};
		ondone();
	}

	$effect(() => {
		source = sourceName;
		dialog?.showModal();
		void loadDatasets();
	});
</script>

<dialog bind:this={dialog} oncancel={onclose} aria-labelledby="replicate-title">
	<form onsubmit={submit} autocomplete="off">
		<h2 id="replicate-title">Replicate to another server</h2>
		{#if done}
			<p role="status">{done.text}</p>
			{#if done.warning}<p class="error" role="alert">{done.warning}</p>{/if}
			<p class="muted small">It then runs after each snapshot of the snapshot task. The target dataset is read-only on the other server.</p>
			<div class="buttons"><span class="spacer"></span><button type="button" class="primary" onclick={onclose}>Close</button></div>
		{:else}
			<p class="muted small">
				Copies a dataset's snapshots to a new dataset on another server Remora knows, and keeps it up to date: after each snapshot of a snapshot task, TrueNAS sends the changes over SSH. The target is made read-only and old snapshots follow the source's.
			</p>
			<label>
				<span>Dataset on this server</span>
				<input type="text" list="replicate-datasets" bind:value={source} required maxlength="255" autocomplete="off" spellcheck="false" />
				<datalist id="replicate-datasets">{#each datasets as d (d)}<option value={d}></option>{/each}</datalist>
			</label>
			<label class="check"><input type="checkbox" bind:checked={recursive} /> Include the datasets below it</label>
			<label>
				<span>To server</span>
				<select bind:value={target} required>
					{#each targets as t (t.id)}<option value={t.id} disabled={!t.connected}>{t.hostname ?? t.name}{t.connected ? '' : ' (not connected)'}</option>{/each}
				</select>
			</label>
			<label>
				<span>New dataset there <span class="muted">(must not exist yet, like tank/backups/scratch)</span></span>
				<input type="text" bind:value={targetDataset} required maxlength="255" autocomplete="off" spellcheck="false" />
			</label>
			<label>
				<span>Take snapshots</span>
				<select bind:value={rhythm}>{#each SNAPSHOT_RHYTHMS as r (r)}<option value={r}>{RHYTHM_LABELS[r]}</option>{/each}</select>
			</label>
			<label class="check"><input type="checkbox" bind:checked={runNow} /> Take a snapshot and start the first copy now</label>
			<ReplicationEncryptionFields where="on the other server" bind:enabled={encrypt} bind:passphrase bind:again={passphraseAgain} bind:accepted={noRecovery} />

			<fieldset>
				<legend>An administrator of {chosen?.hostname ?? chosen?.name ?? 'the other server'}</legend>
				<p class="muted small">Used once, to let this server's TrueNAS install its SSH key there. Remora does not keep it, log it or write it in the audit log. Leave it empty if the SSH connection to that server already exists (from an earlier replication); Remora says so if it does not.</p>
				<label><span>User name</span><input type="text" bind:value={username} autocomplete="off" spellcheck="false" /></label>
				<label><span>Password</span><input type="password" bind:value={password} autocomplete="new-password" /></label>
				<label><span>One-time code <span class="muted">(only if it has two-factor)</span></span><input type="text" bind:value={otp} inputmode="numeric" autocomplete="off" /></label>
				{#if chosen?.pinned}
					<label class="check">
						<input type="checkbox" bind:checked={acceptCert} />
						That server uses a certificate TrueNAS cannot check (Remora pins it): go on without TrueNAS checking it, for this one connection
					</label>
				{/if}
			</fieldset>

			<label>
				<span>Type <span class="mono">{targetDataset.trim() || 'the new dataset'}</span> to confirm</span>
				<input type="text" bind:value={typed} autocomplete="off" spellcheck="false" />
			</label>
			{#if message}<p class="error" role="alert">{message}</p>{/if}
			{#if problem}<p class="muted small" role="status">Not ready: {problem}</p>{/if}
			<div class="buttons">
				<span class="spacer"></span>
				<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
				<button type="submit" class="primary" disabled={busy || !!problem}>{busy ? 'Setting up…' : 'Set up replication'}</button>
			</div>
		{/if}
	</form>
</dialog>

<style>
	dialog {
		width: min(600px, calc(100vw - 2rem));
		max-height: calc(100vh - 2rem);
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
	fieldset {
		display: grid;
		gap: 0.6rem;
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 0.8rem;
		margin: 0;
	}
	legend {
		font-size: 0.85rem;
		font-weight: 600;
		padding: 0 0.3rem;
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
	input[type='password'],
	select {
		font: inherit;
		font-weight: 400;
		color: inherit;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.45rem 0.6rem;
	}
	.check {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
		font-weight: 400;
	}
	p {
		margin: 0;
		overflow-wrap: anywhere;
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
</style>
