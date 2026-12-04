<script lang="ts">
	import { tick } from 'svelte';
	import type { NfsShare, SmbShare } from '#lib/live.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		kind: 'smb' | 'nfs';
		/** The share to edit, or null to create one. */
		share: SmbShare | NfsShare | null;
		onclose: () => void;
	}

	let { kind, share, onclose }: Props = $props();

	// The form takes the share as it is when the editor opens; the editor is closed and
	// reopened to edit another one.
	// svelte-ignore state_referenced_locally
	const original = share;
	// svelte-ignore state_referenced_locally
	const k = kind;
	const smb = original as SmbShare | null;
	const nfs = original as NfsShare | null;
	const creating = original === null;

	let name = $state(k === 'smb' ? String(smb?.name ?? '') : '');
	let path = $state(String(original?.path ?? ''));
	let comment = $state(String(original?.comment ?? ''));
	let enabled = $state(original?.enabled ?? true);
	let readonly = $state(k === 'smb' ? Boolean(smb?.readonly) : Boolean(nfs?.ro));
	let browsable = $state(k === 'smb' ? (smb?.browsable ?? true) : true);
	let networksText = $state(k === 'nfs' ? (nfs?.networks ?? []).join('\n') : '');
	let hostsText = $state(k === 'nfs' ? (nfs?.hosts ?? []).join('\n') : '');

	let busy = $state(false);
	let message = $state<string | null>(null);
	let confirmingDelete = $state(false);
	let mountpoints = $state<string[]>([]);
	let dialog: HTMLDialogElement | undefined = $state();

	const lines = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
	const same = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((x, i) => x === b[i]);

	/** Only fields that differ from the share as it is now (everything, when creating). */
	function changes(): Record<string, unknown> {
		const out: Record<string, unknown> = {};
		const set = (key: string, now: unknown, before: unknown) => {
			if (creating || now !== before) out[key] = now;
		};
		set('path', path.trim(), original?.path);
		set('comment', comment.trim(), original?.comment ?? '');
		set('enabled', enabled, original?.enabled);
		if (k === 'smb') {
			set('name', name.trim(), smb?.name);
			set('readonly', readonly, smb?.readonly);
			set('browsable', browsable, smb?.browsable);
		} else {
			set('ro', readonly, nfs?.ro);
			const nets = lines(networksText);
			const hs = lines(hostsText);
			if (creating || !same(nets, nfs?.networks ?? [])) out.networks = nets;
			if (creating || !same(hs, nfs?.hosts ?? [])) out.hosts = hs;
		}
		return out;
	}

	async function save(e: SubmitEvent) {
		e.preventDefault();
		const body = changes();
		if (!creating && Object.keys(body).length === 0) return onclose();
		busy = true;
		message = null;
		const url = creating ? `/api/shares/${k}` : `/api/shares/${k}/${original!.id}`;
		const result = await postJson(url, body);
		busy = false;
		if (result.ok) onclose();
		else message = result.message;
	}

	async function remove() {
		busy = true;
		message = null;
		const result = await postJson(`/api/shares/${k}/${original!.id}/delete`);
		busy = false;
		if (result.ok) onclose();
		else message = result.message;
	}

	$effect(() => {
		dialog?.showModal();
		// Dataset mountpoints as path suggestions.
		void fetch('/api/datasets?limit=500')
			.then((r) => (r.ok ? r.json() : null))
			.then((d: { rows?: Array<{ mountpoint?: unknown }> } | null) => {
				mountpoints = (d?.rows ?? []).map((r) => r.mountpoint).filter((m): m is string => typeof m === 'string' && m.startsWith('/mnt/'));
			})
			.catch(() => {});
		void tick();
	});

	const title = creating ? `New ${k.toUpperCase()} share` : k === 'smb' ? `SMB share ${smb?.name}` : `NFS share ${nfs?.path}`;
</script>

<dialog bind:this={dialog} oncancel={onclose} aria-labelledby="share-editor-title">
	<form onsubmit={save}>
		<h2 id="share-editor-title">{title}</h2>

		{#if kind === 'smb'}
			<label>
				Name
				<input type="text" bind:value={name} required maxlength="80" autocomplete="off" />
			</label>
		{/if}
		<label>
			Path
			<input type="text" bind:value={path} required list="share-paths" placeholder="/mnt/pool/dataset" autocomplete="off" spellcheck="false" />
			<datalist id="share-paths">
				{#each mountpoints as m (m)}<option value={m}></option>{/each}
			</datalist>
		</label>
		<label>
			Comment
			<input type="text" bind:value={comment} maxlength="1024" />
		</label>
		{#if kind === 'nfs'}
			<label>
				Networks <span class="muted">(CIDR, one per line; empty with no hosts means everyone)</span>
				<textarea bind:value={networksText} rows="2" spellcheck="false" placeholder="10.2.1.0/24"></textarea>
			</label>
			<label>
				Hosts <span class="muted">(names or addresses, one per line)</span>
				<textarea bind:value={hostsText} rows="2" spellcheck="false"></textarea>
			</label>
		{/if}

		<div class="checks">
			<label class="check"><input type="checkbox" bind:checked={enabled} /> Enabled</label>
			<label class="check"><input type="checkbox" bind:checked={readonly} /> Read-only</label>
			{#if kind === 'smb'}
				<label class="check"><input type="checkbox" bind:checked={browsable} /> Visible when browsing the network</label>
			{/if}
		</div>

		{#if message}<p class="error" role="alert">{message}</p>{/if}

		{#if confirmingDelete}
			<div class="confirm" role="alert">
				<p>
					Delete this share? Clients lose access. <strong>The files in {original?.path} are not touched.</strong>
				</p>
				<div class="buttons">
					<button type="button" onclick={() => (confirmingDelete = false)} disabled={busy}>Keep it</button>
					<button type="button" class="danger" onclick={remove} disabled={busy}>{busy ? 'Deleting…' : 'Delete share'}</button>
				</div>
			</div>
		{:else}
			<div class="buttons">
				{#if !creating}
					<button type="button" class="danger-link" onclick={() => (confirmingDelete = true)} disabled={busy}>Delete…</button>
				{/if}
				<span class="spacer"></span>
				<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
				<button type="submit" class="primary" disabled={busy}>{busy ? 'Saving…' : creating ? 'Create share' : 'Save'}</button>
			</div>
			<p class="muted small">Advanced settings (purpose presets, auditing, user mapping, security) are in the TrueNAS UI.</p>
		{/if}
	</form>
</dialog>

<style>
	dialog {
		width: min(520px, calc(100vw - 2rem));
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
		overflow-wrap: anywhere;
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
	}
	textarea {
		font-family: var(--mono);
		font-size: 0.85rem;
		resize: vertical;
	}
	.checks {
		display: grid;
		gap: 0.35rem;
	}
	.check {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		font-weight: 400;
	}
	.buttons {
		display: flex;
		gap: 0.5rem;
		align-items: center;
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
	.danger {
		background: var(--bad);
		border-color: var(--bad);
		color: #fff;
	}
	.danger-link {
		border: none;
		background: none;
		color: var(--bad);
		padding-left: 0;
	}
	.confirm {
		display: grid;
		gap: 0.6rem;
		padding: 0.8rem;
		border-radius: 6px;
		border: 1px solid color-mix(in srgb, var(--bad) 40%, transparent);
		background: color-mix(in srgb, var(--bad) 8%, transparent);
	}
	.confirm p {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.error {
		margin: 0;
		color: var(--bad);
		overflow-wrap: anywhere;
	}
	.small {
		margin: 0;
		font-size: 0.78rem;
	}
</style>
