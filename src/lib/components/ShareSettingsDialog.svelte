<script lang="ts">
	/**
	 * Change the SMB or the NFS service settings. Only what differs is sent; the server checks everything again on a fresh read.
	 * SMB: a tick that open connections may end (any change but the description) and one that SMB 1 is insecure. NFS: a tick that the service restarts and the name typed (while it runs).
	 */
	import {
		NFS_PROTOCOLS,
		NFS_PROTOCOL_LABEL,
		SMB_ENCRYPTION,
		SMB_ENCRYPTION_LABEL,
		SMB_PROTOCOLS,
		SMB_PROTOCOL_LABEL,
		nfsChangeSet,
		nfsValueProblems,
		nfsWarnings,
		smbChangeSet,
		smbDisruptive,
		smbValueProblems,
		smbWarnings,
		type NfsProtocol,
		type NfsSettings,
		type SmbSettings
	} from '#lib/share-settings.ts';
	import { postJson } from '#lib/write.ts';

	type Props =
		| { kind: 'smb'; smb: SmbSettings; addresses: string[]; running: boolean; directoryBound: boolean; onclose: () => void; ondone: (text: string) => void }
		| { kind: 'nfs'; nfs: NfsSettings; addresses: string[]; running: boolean; onclose: () => void; ondone: (text: string) => void };
	let props: Props = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let busy = $state(false);
	let message = $state<string | null>(null);
	let acceptA = $state(false);
	let acceptB = $state(false);
	let typed = $state('');

	// SMB fields
	const smb0 = props.kind === 'smb' ? props.smb : null;
	let netbiosname = $state(smb0?.netbiosname ?? '');
	let workgroup = $state(smb0?.workgroup ?? '');
	let description = $state(smb0?.description ?? '');
	let minimumProtocol = $state(smb0?.minimumProtocol ?? 'SMB2');
	let encryption = $state(smb0?.encryption ?? 'DEFAULT');
	let aapl = $state(smb0?.aapl ?? false);
	let localmaster = $state(smb0?.localmaster ?? false);
	let multichannel = $state(smb0?.multichannel ?? false);
	let smbBind = $state<string[]>([...(smb0?.bindip ?? [])]);

	// NFS fields
	const nfs0 = props.kind === 'nfs' ? props.nfs : null;
	let protocols = $state<NfsProtocol[]>([...(nfs0?.protocols ?? [])]);
	let nfsBind = $state<string[]>([...(nfs0?.bindip ?? [])]);
	let mountd = $state(nfs0?.mountdPort === null || nfs0 === null ? '' : String(nfs0.mountdPort));
	let statd = $state(nfs0?.rpcstatdPort === null || nfs0 === null ? '' : String(nfs0.rpcstatdPort));
	let lockd = $state(nfs0?.rpclockdPort === null || nfs0 === null ? '' : String(nfs0.rpclockdPort));
	let manageGids = $state(nfs0?.userdManageGids ?? false);

	$effect(() => {
		dialog?.showModal();
	});

	const toggle = <T,>(list: T[], v: T, on: boolean): T[] => (on ? (list.includes(v) ? list : [...list, v]) : list.filter((x) => x !== v));
	const portValue = (s: string): number | null | 'bad' => (s.trim() === '' ? null : /^\d{1,5}$/.test(s.trim()) ? Number(s.trim()) : 'bad');

	const smbWanted = $derived({ netbiosname: netbiosname.trim(), workgroup: workgroup.trim(), description, minimumProtocol, encryption, aapl, localmaster, multichannel, bindip: smbBind });
	const smbChanges = $derived(props.kind === 'smb' ? smbChangeSet(props.smb, smbWanted) : {});
	const portsBad = $derived([mountd, statd, lockd].some((p) => portValue(p) === 'bad'));
	const nfsWanted = $derived({
		protocols,
		bindip: nfsBind,
		mountdPort: portValue(mountd) === 'bad' ? null : (portValue(mountd) as number | null),
		rpcstatdPort: portValue(statd) === 'bad' ? null : (portValue(statd) as number | null),
		rpclockdPort: portValue(lockd) === 'bad' ? null : (portValue(lockd) as number | null),
		userdManageGids: manageGids
	});
	const nfsChanges = $derived(props.kind === 'nfs' ? nfsChangeSet(props.nfs, nfsWanted) : {});
	const changes = $derived(props.kind === 'smb' ? smbChanges : nfsChanges);
	const count = $derived(Object.keys(changes).length);

	const problems = $derived.by(() => {
		if (props.kind === 'smb') return smbValueProblems(smbChanges, props.addresses);
		const p = nfsValueProblems(nfsChanges, props.nfs, props.addresses);
		if (portsBad) p.push('A port is a whole number from 1 to 65535, or empty.');
		return p;
	});
	const warnings = $derived(props.kind === 'smb' ? smbWarnings(smbChanges) : count ? nfsWarnings(nfsChanges, props.nfs) : []);

	// The ticks that are needed right now.
	const needsInsecure = $derived(props.kind === 'smb' && smbChanges.minimumProtocol === 'SMB1');
	const needsDisconnect = $derived(props.kind === 'smb' && props.running && smbDisruptive(smbChanges));
	const needsRestart = $derived(props.kind === 'nfs' && props.running && count > 0);
	const blockedByDirectory = $derived(props.kind === 'smb' && props.directoryBound && (smbChanges.netbiosname !== undefined || smbChanges.workgroup !== undefined));
	const ready = $derived(
		!busy &&
			count > 0 &&
			problems.length === 0 &&
			!blockedByDirectory &&
			(!needsInsecure || acceptB) &&
			(!needsDisconnect || acceptA) &&
			(!needsRestart || (acceptA && typed.trim() === 'nfs'))
	);
	const why = $derived(
		count === 0 ? 'Nothing is changed yet.' : problems[0] ?? (blockedByDirectory ? 'The NetBIOS name and workgroup come from the directory this server is bound to.' : null)
	);

	async function go(): Promise<void> {
		if (!ready) return;
		busy = true;
		message = null;
		const body =
			props.kind === 'smb'
				? { action: 'smb-update', changes: smbChanges, acceptDisconnect: acceptA, acceptInsecure: acceptB }
				: { action: 'nfs-update', changes: nfsChanges, acceptRestart: acceptA, confirm: typed.trim() };
		const r = await postJson('/api/shares/settings', body);
		busy = false;
		if (!r.ok) {
			message = r.message;
			return;
		}
		props.ondone(props.kind === 'smb' ? 'The SMB settings were changed.' : 'The NFS settings were changed.');
	}
</script>

<dialog bind:this={dialog} onclose={props.onclose} aria-labelledby="ss-title">
	<form class="body" onsubmit={(e) => (e.preventDefault(), void go())}>
		<h2 id="ss-title">{props.kind === 'smb' ? 'SMB settings' : 'NFS settings'}</h2>

		{#if props.kind === 'smb'}
			<div class="grid">
				<label>
					<span>NetBIOS name</span>
					<input type="text" bind:value={netbiosname} maxlength="15" autocomplete="off" spellcheck="false" disabled={props.directoryBound} />
				</label>
				<label>
					<span>Workgroup</span>
					<input type="text" bind:value={workgroup} maxlength="15" autocomplete="off" spellcheck="false" disabled={props.directoryBound} />
				</label>
			</div>
			{#if props.directoryBound}<p class="muted small">This server is bound to a directory, which sets the NetBIOS name and workgroup. Leave the directory first to change them.</p>{/if}
			<label>
				<span>Description (optional)</span>
				<input type="text" bind:value={description} maxlength="255" autocomplete="off" />
			</label>
			<label>
				<span>Oldest SMB version allowed</span>
				<select bind:value={minimumProtocol}>
					{#each SMB_PROTOCOLS as p (p)}<option value={p}>{SMB_PROTOCOL_LABEL[p]}</option>{/each}
				</select>
			</label>
			<label>
				<span>Encryption</span>
				<select bind:value={encryption}>
					{#each SMB_ENCRYPTION as e (e)}<option value={e}>{SMB_ENCRYPTION_LABEL[e]}</option>{/each}
				</select>
			</label>
			<div class="checks">
				<label class="check"><input type="checkbox" bind:checked={multichannel} /> <span>Multichannel (SMB 3 over several network cards at once)</span></label>
				<label class="check"><input type="checkbox" bind:checked={aapl} /> <span>Apple extensions (needed for Time Machine)</span></label>
				<label class="check"><input type="checkbox" bind:checked={localmaster} /> <span>Take part in local master browser elections (NetBIOS)</span></label>
			</div>
			<fieldset>
				<legend>Listen on</legend>
				<p class="muted small">None ticked: every address.</p>
				{#each props.addresses as a (a)}
					<label class="check"><input type="checkbox" checked={smbBind.includes(a)} onchange={(e) => (smbBind = toggle(smbBind, a, e.currentTarget.checked))} /> <span class="mono">{a}</span></label>
				{/each}
			</fieldset>
		{:else}
			<fieldset>
				<legend>NFS versions offered</legend>
				{#each NFS_PROTOCOLS as p (p)}
					<label class="check"><input type="checkbox" checked={protocols.includes(p)} onchange={(e) => (protocols = toggle(protocols, p, e.currentTarget.checked))} /> <span>{NFS_PROTOCOL_LABEL[p]}</span></label>
				{/each}
			</fieldset>
			<fieldset>
				<legend>Listen on</legend>
				<p class="muted small">None ticked: every address.</p>
				{#each props.addresses as a (a)}
					<label class="check"><input type="checkbox" checked={nfsBind.includes(a)} onchange={(e) => (nfsBind = toggle(nfsBind, a, e.currentTarget.checked))} /> <span class="mono">{a}</span></label>
				{/each}
			</fieldset>
			<fieldset>
				<legend>Fixed ports (optional)</legend>
				<p class="muted small">Empty: TrueNAS picks one. Fix them only when a firewall sits between the clients and this server.</p>
				<div class="grid3">
					<label><span>mountd</span><input type="text" inputmode="numeric" bind:value={mountd} autocomplete="off" /></label>
					<label><span>statd</span><input type="text" inputmode="numeric" bind:value={statd} autocomplete="off" /></label>
					<label><span>lockd</span><input type="text" inputmode="numeric" bind:value={lockd} autocomplete="off" /></label>
				</div>
			</fieldset>
			<label class="check"><input type="checkbox" bind:checked={manageGids} /> <span>Let the server look up each user's groups itself (when a client sends more than 16 groups)</span></label>
		{/if}

		{#each warnings as w (w)}<p class="warn small" role="status">{w}</p>{/each}
		{#if needsInsecure}
			<label class="check"><input type="checkbox" bind:checked={acceptB} /> <span>I know SMB 1 is insecure and I want it anyway.</span></label>
		{/if}
		{#if needsDisconnect}
			<label class="check"><input type="checkbox" bind:checked={acceptA} /> <span>I know connections open now may end while the service applies this.</span></label>
		{/if}
		{#if needsRestart}
			<label class="check"><input type="checkbox" bind:checked={acceptA} /> <span>I know the NFS service restarts and every NFS client pauses.</span></label>
			<label>
				<span>Type <span class="mono">nfs</span> to confirm</span>
				<input type="text" bind:value={typed} autocomplete="off" spellcheck="false" />
			</label>
		{/if}
		{#if why && count > 0}<p class="error small" role="alert">{why}</p>{/if}
		{#if message}<p class="error" role="alert">{message}</p>{/if}
		<div class="buttons">
			<span class="muted small">{count === 0 ? 'Nothing is changed yet.' : `${count} ${count === 1 ? 'setting' : 'settings'} changed`}</span>
			<span class="spacer"></span>
			<button type="button" onclick={() => dialog?.close()} disabled={busy}>Cancel</button>
			<button type="submit" class="primary" disabled={!ready}>{busy ? 'Working…' : 'Save'}</button>
		</div>
	</form>
</dialog>

<style>
	dialog {
		width: min(560px, calc(100vw - 2rem));
		max-height: calc(100vh - 2rem);
		overflow-x: hidden;
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--panel);
		color: var(--text);
	}
	dialog::backdrop {
		background: #0007;
	}
	.body {
		min-width: 0;
		display: grid;
		gap: 0.8rem;
		padding: 1.25rem;
	}
	h2 {
		margin: 0;
	}
	input[type="text"],
	select {
		width: 100%;
		box-sizing: border-box;
		min-width: 0;
	}
	.grid > label,
	.grid3 > label,
	.body > label {
		min-width: 0;
	}
	.grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.8rem;
	}
	.grid3 {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 0.8rem;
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
	.checks {
		display: grid;
		gap: 0.4rem;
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
	.buttons {
		display: flex;
		gap: 0.5rem;
		align-items: center;
	}
	.spacer {
		flex: 1;
	}
	.small {
		font-size: 0.8rem;
		margin: 0;
	}
	.mono {
		font-family: var(--mono, monospace);
	}
	.warn {
		color: var(--warn, #b80);
	}
	.error {
		color: var(--bad);
		margin: 0;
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
	@media (max-width: 520px) {
		.grid,
		.grid3 {
			grid-template-columns: 1fr;
		}
	}
</style>
