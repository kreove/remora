<script lang="ts">
	import { href } from '#lib/href.ts';
	import { tick } from 'svelte';
	import { ALERT_KEYS, type AlertKey, alertPairProblem, CHOICES, type ChoiceKey, type DatasetDetail, joinSize, CREATE_CHOICE_KEYS, MIN_QUOTA, SIZE_KEYS, SYNC_OFF_WARNING, SIZE_UNITS, type SizeKey, type SizeUnit, splitSize } from '#lib/datasets.ts';
	import type { FilesAccess } from '#lib/files-access.ts';
	import { formatBytes } from '#lib/format.ts';
	import { postJson } from '#lib/write.ts';
	import { NO_RECOVERY_WARNING, passphraseProblem } from '#lib/encryption.ts';
	import EncryptionPanel from './EncryptionPanel.svelte';

	interface Props {
		/** The dataset to edit, or null to create one below `parent`. */
		name: string | null;
		parent?: string;
		onclose: () => void;
		/** Switch to creating a dataset inside this one. */
		oncreate?: (parent: string) => void;
		/** Switch to renaming (or moving) this dataset, or promoting it when it is a clone. */
		onmove?: (name: string, mode: 'rename' | 'promote') => void;
		/** Opens the user and group quotas of this dataset. */
		onquota?: (name: string) => void;
	}

	let { name, parent = '', onclose, oncreate, onmove, onquota }: Props = $props();

	// svelte-ignore state_referenced_locally
	const creating = name === null;

	let detail = $state<DatasetDetail | null>(null);
	let loadError = $state<string | null>(null);
	let busy = $state(false);
	let message = $state<string | null>(null);
	let confirmingDelete = $state(false);
	let typed = $state('');
	let dialog: HTMLDialogElement | undefined = $state();
	let names = $state<string[]>([]);

	// Form state. A size is an amount and a unit (GiB or TiB); an empty amount means none.
	let comments = $state('');
	let sizes = $state<Record<SizeKey, string>>({ quota: '', refquota: '', reservation: '', refreservation: '' });
	let units = $state<Record<SizeKey, SizeUnit>>({ quota: 'GiB', refquota: 'GiB', reservation: 'GiB', refreservation: 'GiB' });
	/** What the form showed when the dataset was loaded, so a size that was not touched is not sent back rounded. */
	let shownSizes: Record<SizeKey, { amount: string; unit: SizeUnit }> | null = null;
	// Quota alert levels in percent; empty means inherit.
	let alerts = $state<Record<AlertKey, string>>({ quota_warning: '', quota_critical: '', refquota_warning: '', refquota_critical: '' });
	let choices = $state<Record<ChoiceKey, string>>({ compression: 'INHERIT', atime: 'INHERIT', readonly: 'INHERIT', snapdir: 'INHERIT', recordsize: 'INHERIT', sync: 'INHERIT', copies: 'INHERIT', exec: 'INHERIT' });
	let acceptSyncOff = $state(false);
	// A new dataset can be encrypted with a passphrase typed here; it goes to TrueNAS once and is not kept.
	let encrypt = $state(false);
	let passphrase = $state('');
	let passphrase2 = $state('');
	let acceptNoRecovery = $state(false);
	// svelte-ignore state_referenced_locally
	let parentName = $state(parent);
	let childName = $state('');
	let shareType = $state('GENERIC');

	const SIZE_LABELS: Record<SizeKey, { label: string; hint: string }> = {
		quota: { label: 'Quota', hint: 'most this dataset and everything below it may use' },
		refquota: { label: 'Quota for this dataset only', hint: 'not counting snapshots or datasets below' },
		reservation: { label: 'Reservation', hint: 'space kept free for it and what is below' },
		refreservation: { label: 'Reservation for this dataset only', hint: 'space kept free for its own data' }
	};
	const ALERT_LABELS: Record<AlertKey, string> = {
		quota_warning: 'Warn at',
		quota_critical: 'Critical at',
		refquota_warning: 'Warn at',
		refquota_critical: 'Critical at'
	};
	const CHOICE_LABELS: Record<ChoiceKey, string> = {
		compression: 'Compression',
		atime: 'Update access times',
		readonly: 'Read-only',
		snapdir: 'Snapshot folder (.zfs)',
		recordsize: 'Record size',
		sync: 'Sync writes',
		copies: 'Copies of each block',
		exec: 'Allow running programs'
	};
	const CHOICE_HINTS: Partial<Record<ChoiceKey, string>> = {
		recordsize: 'The largest block written to a file. Only files written from now on change; larger suits big media files, smaller suits databases.',
		sync: 'Standard honours what a client asks for. Always is safest and slowest. Disabled is fastest and can lose the last seconds of writes.',
		copies: 'Extra copies of every block written from now on, on top of any mirror or RAIDZ. They use that much more space.'
	};
	const SHARE_TYPES = [
		['GENERIC', 'Generic'],
		['SMB', 'SMB shares'],
		['NFS', 'NFS shares'],
		['MULTIPROTOCOL', 'SMB and NFS']
	];

	function fill(d: DatasetDetail) {
		detail = d;
		comments = d.settings.comments;
		const shown = {} as Record<SizeKey, { amount: string; unit: SizeUnit }>;
		for (const key of SIZE_KEYS) {
			shown[key] = splitSize(d.settings[key]);
			sizes[key] = shown[key].amount;
			units[key] = shown[key].unit;
		}
		shownSizes = shown;
		for (const key of ALERT_KEYS) alerts[key] = d.settings[key] === 'INHERIT' ? '' : String(d.settings[key]);
		for (const key of Object.keys(CHOICES) as ChoiceKey[]) choices[key] = d.settings[key];
		acceptSyncOff = false;
	}

	async function load() {
		if (name === null) return;
		try {
			const res = await fetch(`/api/datasets/item?name=${encodeURIComponent(name)}`);
			const body = await res.json().catch(() => null);
			if (!res.ok) throw new Error(body?.message ?? `HTTP ${res.status}`);
			fill(body as DatasetDetail);
			void loadAccess();
		} catch (err) {
			loadError = (err as Error).message;
		}
	}

	// The Files page needs a read-only export on file03; the pod mounts the dataset by itself once it is there.
	let access = $state<FilesAccess | null>(null);
	let exporting = $state(false);
	let accessNote = $state<string | null>(null);
	let accessError = $state<string | null>(null);
	let checking = $state(false);
	let writableBusy = $state(false);

	/** Puts this dataset on the writable list, takes it off, or changes whether its children are included. */
	async function setWritable(writable: boolean, children: boolean) {
		writableBusy = true;
		accessError = null;
		accessNote = null;
		const result = await postJson('/api/files/writable', { dataset: name, writable, children });
		writableBusy = false;
		if (!result.ok) return void (accessError = result.message);
		accessNote = writable ? `${name} is writable from the Files page${children ? ', with the datasets below it' : ''}.` : `${name} is no longer on the writable list.`;
		await loadAccess();
	}

	async function loadAccess() {
		if (name === null) return;
		try {
			const res = await fetch(`/api/datasets/files-access?name=${encodeURIComponent(name)}`);
			access = res.ok ? ((await res.json()) as FilesAccess) : null;
		} catch {
			access = null;
		}
	}

	async function makeExport() {
		exporting = true;
		accessError = null;
		accessNote = null;
		const result = await postJson<{ share: number | null; hosts: string[] }>('/api/datasets/files-export', { name });
		exporting = false;
		if (!result.ok) return void (accessError = result.message);
		accessNote = `Exported read-only to ${result.data.hosts.join(', ')}${result.data.share !== null ? ` (NFS share ${result.data.share})` : ''}.`;
		await loadAccess();
	}

	async function recheck() {
		checking = true;
		accessError = null;
		accessNote = null;
		await loadAccess();
		checking = false;
		if (access?.mounted) accessNote = 'It is on the Files page now.';
	}

	function options(key: ChoiceKey): Array<{ value: string; label: string }> {
		const eff = detail?.effective[key];
		const list = [...CHOICES[key]];
		const current = detail?.settings[key];
		if (current && !list.includes(current)) list.push(current);
		return list.map((value) => ({
			value,
			label: value === 'INHERIT' ? (eff ? `Inherit (${eff.value}${eff.from ? ` from ${eff.from}` : ''})` : 'Inherit from the parent') : value
		}));
	}

	/** What an empty alert field falls back to, for the placeholder. */
	function alertPlaceholder(key: AlertKey): string {
		const e = detail?.effective_alerts[key];
		return e ? `inherit (${e.value}%${e.from ? ` from ${e.from}` : ''})` : 'inherit';
	}

	/** The alert levels as numbers or INHERIT, or the first problem. */
	function readAlerts(keys: readonly AlertKey[]): { values: Partial<Record<AlertKey, number | 'INHERIT'>>; bad: string | null } {
		const values: Partial<Record<AlertKey, number | 'INHERIT'>> = {};
		for (const key of keys) {
			const t = alerts[key].trim();
			if (t === '') {
				values[key] = 'INHERIT';
				continue;
			}
			const n = Number(t);
			if (!/^[0-9]{1,3}$/.test(t) || n > 100) return { values, bad: `${key.startsWith('ref') ? 'Dataset only: ' : ''}${ALERT_LABELS[key]} is a whole percentage from 0 to 100, or empty to inherit.` };
			values[key] = n;
		}
		for (const [w, c] of [['quota_warning', 'quota_critical'], ['refquota_warning', 'refquota_critical']] as const) {
			if (!keys.includes(w) || !keys.includes(c)) continue;
			const lo = values[w];
			const hi = values[c];
			const bad = alertPairProblem(typeof lo === 'number' ? lo : (detail?.effective_alerts[w]?.value ?? null), typeof hi === 'number' ? hi : (detail?.effective_alerts[c]?.value ?? null));
			if (bad) return { values, bad: `${w.startsWith('ref') ? 'Quota for this dataset only' : 'Quota'}: ${bad}` };
		}
		return { values, bad: null };
	}

	/** The sizes as bytes, or the first one that can't be read. */
	function readSizes(keys: readonly SizeKey[]): { values: Partial<Record<SizeKey, number | null>>; bad: string | null } {
		const values: Partial<Record<SizeKey, number | null>> = {};
		for (const key of keys) {
			const v = joinSize(sizes[key], units[key]);
			if (v === undefined) return { values, bad: `${SIZE_LABELS[key].label}: write a number like 750, or leave it empty for none.` };
			if (v !== null && (key === 'quota' || key === 'refquota') && v < MIN_QUOTA) return { values, bad: `${SIZE_LABELS[key].label}: at least 1 GiB, or empty for none.` };
			values[key] = v;
		}
		return { values, bad: null };
	}

	/** Only what differs from the dataset as it is now. */
	function changes(): { body: Record<string, unknown>; bad: string | null } {
		const body: Record<string, unknown> = {};
		const d = detail!;
		if (comments.trim() !== d.settings.comments) body.comments = comments.trim();
		const { values, bad } = readSizes(SIZE_KEYS);
		if (bad) return { body, bad };
		for (const key of SIZE_KEYS) {
			const was = shownSizes?.[key];
			const untouched = was && was.amount === sizes[key] && was.unit === units[key];
			if (!untouched && values[key] !== d.settings[key]) body[key] = values[key];
		}
		const a = readAlerts(ALERT_KEYS);
		if (a.bad) return { body, bad: a.bad };
		for (const key of ALERT_KEYS) if (a.values[key] !== d.settings[key]) body[key] = a.values[key];
		for (const key of Object.keys(CHOICES) as ChoiceKey[]) if (choices[key] !== d.settings[key]) body[key] = choices[key];
		return { body, bad: null };
	}

	// --- the form is split in sections; every field stays mounted, so nothing typed is lost when switching ---
	type TabId = 'general' | 'space' | 'settings' | 'encryption' | 'files';
	let tab = $state<TabId>('general');
	const tabs = $derived.by(() => {
		const list: Array<{ id: TabId; label: string }> = [
			{ id: 'general', label: 'General' },
			{ id: 'space', label: 'Space' },
			{ id: 'settings', label: 'Settings' }
		];
		if (creating || detail?.encryption) list.push({ id: 'encryption', label: 'Encryption' });
		if (!creating && access?.configured && !access.blocked) list.push({ id: 'files', label: 'Files page' });
		return list;
	});

	function tabKeys(e: KeyboardEvent): void {
		const ids = tabs.map((t) => t.id);
		const at = ids.indexOf(tab);
		const next = e.key === 'ArrowRight' ? ids[(at + 1) % ids.length] : e.key === 'ArrowLeft' ? ids[(at - 1 + ids.length) % ids.length] : e.key === 'Home' ? ids[0] : e.key === 'End' ? ids[ids.length - 1] : null;
		if (!next) return;
		e.preventDefault();
		tab = next;
		document.getElementById(`tab-${next}`)?.focus();
	}

	/** A field the browser refuses (a missing name) may sit on a section that is not showing: go there. */
	function showInvalid(e: Event): void {
		const panel = (e.target as HTMLElement).closest<HTMLElement>('[role="tabpanel"]');
		const id = panel?.id.replace('panel-', '') as TabId | undefined;
		if (id && tabs.some((t) => t.id === id)) tab = id;
	}

	async function save(e: SubmitEvent) {
		e.preventDefault();
		message = null;
		if (creating) {
			const { values, bad } = readSizes(['quota']);
				if (bad) return void ((tab = 'space'), (message = bad));
				const body: Record<string, unknown> = { parent: parentName.trim(), name: childName.trim(), shareType };
			if (comments.trim()) body.comments = comments.trim();
			if (values.quota) body.quota = values.quota;
			const a = readAlerts(['quota_warning', 'quota_critical']);
				if (a.bad) return void ((tab = 'space'), (message = a.bad));
			for (const key of ['quota_warning', 'quota_critical'] as const) if (a.values[key] !== 'INHERIT') body[key] = a.values[key];
			for (const key of CREATE_CHOICE_KEYS) if (choices[key] !== 'INHERIT') body[key] = choices[key];
			if (encrypt) {
				const problem = passphraseProblem(passphrase);
					if (problem || passphrase !== passphrase2 || !acceptNoRecovery) tab = 'encryption';
					if (problem) return void (message = problem);
					if (passphrase !== passphrase2) return void (message = 'The two passphrases are not the same.');
					if (!acceptNoRecovery) return void (message = 'Tick the box to say you have saved the passphrase.');
				body.encrypt = true;
				body.passphrase = passphrase;
				body.acceptNoRecovery = true;
			}
			if (body.sync === 'DISABLED') {
				if (!acceptSyncOff) return void ((tab = 'settings'), (message = 'Tick the box to accept that sync off can lose the last seconds of writes.'));
				body.acceptSyncOff = true;
			}
			busy = true;
			const result = await postJson('/api/datasets/create', body);
			busy = false;
			passphrase = '';
			passphrase2 = '';
			if (result.ok) onclose();
			else message = result.message;
			return;
		}
		const { body, bad } = changes();
		if (bad) return void ((tab = 'space'), (message = bad));
		if (body.sync === 'DISABLED' && !acceptSyncOff) return void ((tab = 'settings'), (message = 'Tick the box to accept that sync off can lose the last seconds of writes.'));
		if (Object.keys(body).length === 0) return onclose();
		busy = true;
		if (body.sync === 'DISABLED') body.acceptSyncOff = acceptSyncOff;
		const result = await postJson('/api/datasets/update', { name, ...body });
		busy = false;
		if (result.ok) onclose();
		else message = result.message;
	}

	async function remove() {
		busy = true;
		message = null;
		const result = await postJson('/api/datasets/delete', { name, confirm: typed });
		busy = false;
		if (result.ok) onclose();
		else message = result.message;
	}

	$effect(() => {
		dialog?.showModal();
		void load();
		if (creating) {
			// Dataset names as suggestions for the parent.
			void fetch('/api/datasets?limit=500')
				.then((r) => (r.ok ? r.json() : null))
				.then((d: { rows?: Array<{ name?: unknown; type?: unknown }> } | null) => {
					names = (d?.rows ?? []).filter((r) => r.type === 'FILESYSTEM').map((r) => String(r.name));
				})
				.catch(() => {});
		}
		void tick();
	});

	// svelte-ignore state_referenced_locally
	const title = creating ? 'New dataset' : `Dataset ${name}`;
</script>

<dialog bind:this={dialog} oncancel={onclose} aria-labelledby="dataset-editor-title">
	<form onsubmit={save} oninvalidcapture={showInvalid}>
		<h2 id="dataset-editor-title">{title}</h2>

		{#if !creating && !detail}
			<p class={loadError ? 'error' : 'muted'}>{loadError ?? 'Loading…'}</p>
			<div class="buttons"><span class="spacer"></span><button type="button" onclick={onclose}>Close</button></div>
		{:else if detail?.edit_blocked}
			<p class="muted">{detail.edit_blocked}</p>
			<EncryptionPanel {detail} onchanged={load} />
			<div class="buttons"><span class="spacer"></span><button type="button" onclick={onclose}>Close</button></div>
		{:else}
			<div class="tabs" role="tablist" aria-label="Sections of the form">
				{#each tabs as t (t.id)}
					<button type="button" role="tab" id="tab-{t.id}" aria-selected={tab === t.id} aria-controls="panel-{t.id}" tabindex={tab === t.id ? 0 : -1} class:on={tab === t.id} onclick={() => (tab = t.id)} onkeydown={tabKeys}>{t.label}</button>
				{/each}
			</div>

			<div class="tabpanel" role="tabpanel" id="panel-general" aria-labelledby="tab-general" hidden={tab !== 'general'}>
			{#if creating}
				<label>
					Inside
					<input type="text" bind:value={parentName} required list="dataset-parents" placeholder="pool/dataset" autocomplete="off" spellcheck="false" />
					<datalist id="dataset-parents">
						{#each names as n (n)}<option value={n}></option>{/each}
					</datalist>
				</label>
				<label>
					Name
					<input type="text" bind:value={childName} required maxlength="128" autocomplete="off" spellcheck="false" />
				</label>
				<label>
					Used for <span class="muted">(sets the permission style)</span>
					<select bind:value={shareType}>
						{#each SHARE_TYPES as [value, label] (value)}<option {value}>{label}</option>{/each}
					</select>
				</label>
			{:else if detail}
				<p class="facts muted">
					{#if detail.mountpoint}<span class="mono">{detail.mountpoint}</span> · {/if}
					{detail.used !== null ? `${formatBytes(detail.used)} used` : ''}{detail.available !== null ? `, ${formatBytes(detail.available)} free` : ''}
					· {detail.children} below · {detail.snapshots} snapshot{detail.snapshots === 1 ? '' : 's'}
				</p>
				{#if detail.app_holds.length}
					<p class="facts muted">
						{#each detail.app_holds as h, i (h.app)}{i ? '; ' : 'Mounted by '}<a href={href(`/apps#app-${h.app}`)}>{h.app}</a> ({h.running ? 'running' : 'stopped'}, <span class="mono">{h.source}</span>){/each}.
						{#if detail.app_holds.some((h) => h.running)}A running app keeps its own copy of every dataset that was mounted when it started, which can make a dataset "busy" when you delete it: stop or restart that app first.{/if}
					</p>
				{/if}
				{#if detail.origin}
					<p class="facts muted">
						Clone of <a class="mono" href={href(`/snapshots?dataset=${encodeURIComponent(detail.origin.split('@')[0] ?? '')}`)} title="Show the snapshots of {detail.origin.split('@')[0]}">{detail.origin}</a>.
						That snapshot can't be deleted while this dataset exists.
					</p>
				{/if}
			{/if}

			<label>
				Comment
				<input type="text" bind:value={comments} maxlength="1024" />
			</label>
			</div>

			<div class="tabpanel" role="tabpanel" id="panel-space" aria-labelledby="tab-space" hidden={tab !== 'space'}>
			{#each creating ? (['quota'] as const) : SIZE_KEYS as key (key)}
				<div class="sizefield">
					<label for="size-{key}">{SIZE_LABELS[key].label} <span class="muted">({SIZE_LABELS[key].hint})</span></label>
					<div class="size">
						<input id="size-{key}" type="text" inputmode="decimal" bind:value={sizes[key]} placeholder="none" autocomplete="off" spellcheck="false" />
						<select bind:value={units[key]} aria-label="{SIZE_LABELS[key].label}: unit">
							{#each SIZE_UNITS as u (u)}<option value={u}>{u}</option>{/each}
						</select>
					</div>
					{#if key === 'quota' || key === 'refquota'}
						{@const w = `${key}_warning` as AlertKey}
						{@const c = `${key}_critical` as AlertKey}
						<div class="alerts">
							<span class="muted small">Alert when it is</span>
							<label class="pct">
								{ALERT_LABELS[w]}
								<span class="pctbox"><input type="text" inputmode="numeric" bind:value={alerts[w]} placeholder={alertPlaceholder(w)} autocomplete="off" aria-label="{SIZE_LABELS[key].label}: warning level in percent" /><span class="muted">%</span></span>
							</label>
							<label class="pct">
								{ALERT_LABELS[c]}
								<span class="pctbox"><input type="text" inputmode="numeric" bind:value={alerts[c]} placeholder={alertPlaceholder(c)} autocomplete="off" aria-label="{SIZE_LABELS[key].label}: critical level in percent" /><span class="muted">%</span></span>
							</label>
							<span class="muted small">full</span>
						</div>
					{/if}
				</div>
			{/each}
			</div>

			<div class="tabpanel" role="tabpanel" id="panel-settings" aria-labelledby="tab-settings" hidden={tab !== 'settings'}>
			<div class="grid">
				{#each creating ? CREATE_CHOICE_KEYS : Object.keys(CHOICES) as key (key)}
					{@const k = key as ChoiceKey}
					<label>
						{CHOICE_LABELS[k]}
						<select bind:value={choices[k]}>
							{#each options(k) as o (o.value)}<option value={o.value}>{o.label}</option>{/each}
						</select>
						{#if CHOICE_HINTS[k]}<span class="muted small">{CHOICE_HINTS[k]}</span>{/if}
					</label>
				{/each}
			</div>
			{#if choices.sync === 'DISABLED' && (creating || detail?.settings.sync !== 'DISABLED')}
				<label class="check">
					<input type="checkbox" bind:checked={acceptSyncOff} />
					<span>{SYNC_OFF_WARNING} I accept that.</span>
				</label>
			{/if}
			</div>

			{#if creating || detail?.encryption}
			<div class="tabpanel" role="tabpanel" id="panel-encryption" aria-labelledby="tab-encryption" hidden={tab !== 'encryption'}>
			{#if creating}
				<div class="enc">
					<label class="check">
						<input type="checkbox" bind:checked={encrypt} />
						<span>Encrypt this dataset with a passphrase</span>
					</label>
					{#if encrypt}
						<label>
							Passphrase <span class="muted">(at least 8 characters)</span>
							<input type="password" bind:value={passphrase} autocomplete="new-password" spellcheck="false" />
						</label>
						<label>
							Passphrase again
							<input type="password" bind:value={passphrase2} autocomplete="new-password" spellcheck="false" />
						</label>
						<label class="check">
							<input type="checkbox" bind:checked={acceptNoRecovery} />
							<span>{NO_RECOVERY_WARNING} I have saved it.</span>
						</label>
						<p class="muted small">Remora never stores the passphrase. After a restart of the server the dataset stays locked until it is unlocked here or in TrueNAS.</p>
					{/if}
				</div>
			{:else if detail}
				<EncryptionPanel {detail} onchanged={load} />
			{/if}
			</div>
			{/if}

			{#if !creating && access?.configured && !access.blocked}
				<div class="tabpanel" role="tabpanel" id="panel-files" aria-labelledby="tab-files" hidden={tab !== 'files'}>
				<section class="access" aria-label="Files page">
					<strong>Files page</strong>
					{#if !access.folder}
						<p class="small muted">This server's pools are not mounted in the Remora pod yet, so nothing shows on its Files page. Make the exports here, then add the pools to the Deployment (the Files page of this server prints the lines).</p>
					{/if}
					{#if access.mounted}
						<p class="small">
							Visible on the Files page{#if access.export}: NFS share {access.export.id}, {access.export.ro ? 'read-only' : 'read-write'}{/if}.
						</p>
					{:else if access.export && !access.folder}
						<p class="small ok-text">Exported as NFS share {access.export.id} ({access.export.ro ? 'read-only' : 'read-write'}{access.export.enabled ? '' : ', switched off'}).</p>
					{:else if access.export}
						<p class="small">
							Exported as NFS share {access.export.id} ({access.export.ro ? 'read-only' : 'read-write'}{access.export.enabled ? '' : ', switched off'}), but the Remora pod doesn't see it as its own
							folder yet. A new export usually shows up within a minute: check again. If it stays like this, the export's hosts probably don't include the cluster nodes, or the dataset isn't mounted on
							the file server.
						</p>
						<div class="buttons"><button type="button" onclick={recheck} disabled={checking}>{checking ? 'Checking…' : 'Check again'}</button></div>
					{:else}
						<p class="small">Not on the Files page: this server has no NFS export of this dataset for the cluster nodes. A read-only export is all it needs; there is nothing to add to the Deployment.</p>
						{#if access.hosts.length}
							<div class="buttons">
								<button type="button" onclick={makeExport} disabled={exporting || busy}>{exporting ? 'Exporting…' : 'Create read-only export'}</button>
								<span class="muted small">for {access.hosts.join(', ')}, no user mapping</span>
							</div>
						{:else}
							<p class="muted small">Remora can make the export once REMORA_FILES_EXPORT_HOSTS lists the cluster nodes. Or make it on the Shares page.</p>
						{/if}
					{/if}
					{#if access.writable?.configured}
						{@const w = access.writable}
						<div class="writable">
							<strong class="small">Changes from the Files page</strong>
							{#if w.problem}
								<p class="error small">{w.problem}</p>
							{:else}
								<label class="check">
									<input type="checkbox" checked={w.direct} disabled={writableBusy || busy} onchange={(e) => setWritable(e.currentTarget.checked, w.rule?.children ?? false)} />
									Writable from the Files page
								</label>
								{#if w.direct}
									<label class="check sub">
										<input type="checkbox" checked={w.rule?.children ?? false} disabled={writableBusy || busy} onchange={(e) => setWritable(true, e.currentTarget.checked)} />
										Also the datasets below it
									</label>
									<p class="muted small">Creating, renaming, moving, uploading and deleting work here, and there is no trash.</p>
								{:else if w.rule}
									<p class="small">Already writable through <span class="mono">{w.rule.dataset}</span>, which includes the datasets below it.</p>
								{/if}
								{#if w.ready}
									<p class="small {w.ready.writable ? 'ok-text' : 'muted'}">
										{#if w.ready.writable}The Remora pod can write in this folder (mount, file server and permissions allow it).{:else}Right now it can't: {w.ready.reason}{/if}
									</p>
								{/if}
							{/if}
						</div>
					{/if}
					{#if accessNote}<p class="small ok-text" role="status">{accessNote}</p>{/if}
					{#if accessError}<p class="error" role="alert">{accessError}</p>{/if}
				</section>
				</div>
			{/if}

			{#if message}<p class="error" role="alert">{message}</p>{/if}

			{#if confirmingDelete && detail}
				<div class="confirm" role="alert">
					<p>
						<strong>Delete {detail.name}?</strong> Everything in it is removed
						{detail.used ? `(${formatBytes(detail.used)} used)` : ''}. This can't be undone, and it has no snapshots to bring it back from.
					</p>
					<label>
						Type the name to confirm
						<input type="text" bind:value={typed} autocomplete="off" spellcheck="false" placeholder={detail.name} />
					</label>
					<div class="buttons">
						<button type="button" onclick={() => ((confirmingDelete = false), (typed = ''))} disabled={busy}>Keep it</button>
						<button type="button" class="danger" onclick={remove} disabled={busy || typed !== detail.name}>{busy ? 'Deleting…' : 'Delete dataset'}</button>
					</div>
				</div>
			{:else}
				<div class="buttons">
					{#if detail}
						<button type="button" class="danger-link" onclick={() => (confirmingDelete = true)} disabled={busy || !!detail.delete_blocked} title={detail.delete_blocked ?? undefined}>Delete…</button>
						{#if oncreate}
							<button type="button" class="link" onclick={() => oncreate(detail!.name)} disabled={busy}>New dataset inside…</button>
						{/if}
						{#if onquota && detail.name.includes('/') && !detail.edit_blocked}
							<button type="button" class="link" onclick={() => onquota(detail!.name)} disabled={busy} title="How much each user or group may own of this dataset">User and group quotas…</button>
						{/if}
						{#if onmove && detail.name.includes('/') && !detail.edit_blocked}
							<button type="button" class="link" onclick={() => onmove(detail!.name, 'rename')} disabled={busy} title="Change its name, or move it under another dataset of the same pool">Rename or move…</button>
							{#if detail.origin}
								<button type="button" class="link" onclick={() => onmove(detail!.name, 'promote')} disabled={busy} title="Swap it with the dataset it was cloned from">Promote…</button>
							{/if}
						{/if}
					{/if}
					<span class="spacer"></span>
					<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
					<button type="submit" class="primary" disabled={busy}>{busy ? 'Saving…' : creating ? 'Create dataset' : 'Save'}</button>
				</div>
				{#if detail?.delete_blocked}<p class="muted small">Can't delete: {detail.delete_blocked}</p>{/if}
				<p class="muted small">Permissions (ACLs), deduplication, changing a key and other settings are in the TrueNAS UI.</p>
			{/if}
		{/if}
	</form>
</dialog>

<style>
	dialog {
width: min(620px, calc(100vw - 2rem));
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--panel);
		color: var(--text);
	}
	dialog::backdrop {
		background: #0007;
	}
	.tabs {
		display: flex;
		gap: 0.2rem;
		border-bottom: 1px solid var(--border);
		overflow-x: auto;
		margin-bottom: 0.2rem;
	}
	.tabs button {
		border: none;
		border-bottom: 2px solid transparent;
		border-radius: 6px 6px 0 0;
		background: none;
		padding: 0.5rem 0.85rem;
		margin-bottom: -1px;
		white-space: nowrap;
		color: var(--muted, inherit);
	}
	.tabs button:hover {
		background: var(--panel-2);
	}
	.tabs button.on {
		color: var(--text);
		font-weight: 600;
		border-bottom-color: var(--accent);
	}
	.tabs button:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
	.tabpanel {
		display: grid;
		gap: 0.9rem;
		align-content: start;
		min-height: 13rem;
	}
	.tabpanel[hidden] {
		display: none;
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
	select {
		font: inherit;
		font-weight: 400;
		color: inherit;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.45rem 0.6rem;
	}
	.enc {
		display: grid;
		gap: 0.6rem;
	}
	.sizefield {
		display: grid;
		gap: 0.3rem;
	}
	.sizefield > label {
		display: block;
		font-size: 0.85rem;
		font-weight: 600;
	}
	.sizefield > label .muted {
		font-weight: 400;
	}
	.size {
		display: grid;
		grid-template-columns: 1fr auto;
		gap: 0.4rem;
	}
	.alerts {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem 0.7rem;
	}
	.pct {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		font-size: 0.8rem;
		font-weight: 400;
	}
	.pctbox {
		display: flex;
		align-items: center;
		gap: 0.25rem;
	}
	.pctbox input {
		width: 9.5rem;
	}
	.grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.8rem;
	}
	.facts {
		margin: 0;
		font-size: 0.82rem;
		overflow-wrap: anywhere;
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
	.danger {
		background: var(--bad);
		border-color: var(--bad);
		color: #fff;
	}
	.danger-link,
	.link {
		border: none;
		background: none;
		padding-left: 0;
		padding-right: 0.4rem;
	}
	.danger-link {
		color: var(--bad);
	}
	.link {
		color: var(--accent);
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
	.access {
		display: grid;
		gap: 0.5rem;
		padding: 0.7rem 0.8rem;
		border: 1px solid var(--border);
		border-radius: 6px;
		background: var(--panel-2);
		font-size: 0.85rem;
	}
	.writable {
		display: grid;
		gap: 0.35rem;
		padding-top: 0.5rem;
		border-top: 1px solid var(--border);
	}
	/* the box beside its text: the general `label` rule above stacks them */
	.check {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-weight: 400;
	}
	.writable .sub {
		margin-left: 1.4rem;
	}
	.ok-text {
		color: var(--ok);
	}
	.small {
		margin: 0;
		font-size: 0.78rem;
		overflow-wrap: anywhere;
	}
</style>
