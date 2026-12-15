<script lang="ts">
	import { formatBytes } from '#lib/format.ts';
	import { quotaFill, quotaSizeProblem, quotaTargetProblem, type AccountQuotaRow, type QuotaKind } from '#lib/quota.ts';
	import { ZVOL_UNITS, joinVolumeSize, splitVolumeSize, type ZvolUnit } from '#lib/zvol.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		name: string;
		onclose: () => void;
	}
	let { name, onclose }: Props = $props();

	interface Shaped {
		rows: AccountQuotaRow[];
		more: number;
	}
	interface Loaded {
		users: Shaped | null;
		groups: Shaped | null;
	}

	let loaded = $state<Loaded | null>(null);
	let loadError = $state<string | null>(null);
	let names = $state<{ users: Array<{ name: string; hint: string }>; groups: Array<{ name: string; hint: string }> }>({ users: [], groups: [] });
	let kind = $state<QuotaKind>('USER');
	let who = $state('');
	let amount = $state('');
	let unit = $state<ZvolUnit>('GiB');
	let busy = $state(false);
	let message = $state<string | null>(null);
	let note = $state<string | null>(null);
	let removing = $state<AccountQuotaRow | null>(null);
	let dialog: HTMLDialogElement | undefined = $state();

	const shown = $derived(kind === 'USER' ? loaded?.users : loaded?.groups);
	const bytes = $derived(joinVolumeSize(amount, unit));
	const target = $derived(shown?.rows.find((r) => String(r.id) === who.trim() || r.name === who.trim()));
	const problem = $derived.by(() => {
		const t = quotaTargetProblem(kind, who);
		if (t) return t;
		if (bytes === undefined) return 'Type the size as a number.';
		if (bytes === null) return 'Type how much it may use.';
		return quotaSizeProblem(bytes);
	});

	async function load() {
		try {
			const res = await fetch(`/api/datasets/quotas?name=${encodeURIComponent(name)}`);
			const body = await res.json().catch(() => null);
			if (!res.ok) throw new Error(body?.message ?? `HTTP ${res.status}`);
			loaded = body as Loaded;
		} catch (err) {
			loadError = (err as Error).message;
		}
	}

	async function loadNames() {
		try {
			const res = await fetch('/api/accounts/names');
			if (res.ok) names = await res.json();
		} catch {
			// The picker is a convenience; a typed name still works.
		}
	}

	function pick(row: AccountQuotaRow) {
		who = row.name ?? String(row.id);
		const s = splitVolumeSize(row.quota);
		amount = s.amount;
		unit = s.unit;
		message = null;
		note = null;
		removing = null;
	}

	async function send(body: Record<string, unknown>, done: string) {
		busy = true;
		message = null;
		note = null;
		const result = await postJson<{ who: string }>('/api/datasets/quotas', { name, ...body });
		busy = false;
		if (!result.ok) {
			message = result.message;
			return;
		}
		note = done.replace('{who}', result.data.who);
		removing = null;
		await load();
	}

	function submit(e: SubmitEvent) {
		e.preventDefault();
		if (problem || bytes == null) return;
		void send({ action: 'quota-set', kind, id: who.trim(), size: bytes }, `Set the quota of {who} to ${formatBytes(bytes)}.`);
	}

	function fillClass(row: AccountQuotaRow): string {
		const f = quotaFill(row);
		return f === null ? '' : f >= 1 ? 'full' : f >= 0.9 ? 'near' : '';
	}

	$effect(() => {
		dialog?.showModal();
		void load();
		void loadNames();
	});
</script>

<dialog bind:this={dialog} oncancel={onclose} aria-labelledby="quota-title">
	<div class="wrap">
		<h2 id="quota-title">User and group quotas on {name}</h2>
		<p class="muted small">
			A quota limits how much of this dataset one user or group may own. It is separate from the dataset's own quota. Nothing is deleted when a quota is lower than what
			someone already owns: they just can't write more until they free space. The smallest quota Remora sets is 1 MiB.
		</p>
		<div class="tabs" role="tablist">
			<button type="button" role="tab" aria-selected={kind === 'USER'} class:on={kind === 'USER'} onclick={() => ((kind = 'USER'), (removing = null))}>Users</button>
			<button type="button" role="tab" aria-selected={kind === 'GROUP'} class:on={kind === 'GROUP'} onclick={() => ((kind = 'GROUP'), (removing = null))}>Groups</button>
		</div>
		{#if loadError}
			<p class="error" role="alert">{loadError}</p>
		{:else if !loaded}
			<p class="muted">Loading…</p>
		{:else if !shown}
			<p class="error" role="alert">TrueNAS could not list the {kind === 'USER' ? 'user' : 'group'} quotas of this dataset.</p>
		{:else}
			<div class="table" role="table" aria-label="{kind === 'USER' ? 'User' : 'Group'} quotas">
				<div class="row head" role="row"><span>{kind === 'USER' ? 'User' : 'Group'}</span><span>Owns</span><span>Quota</span><span></span></div>
				{#each shown.rows as row (row.id)}
					<div class="row" role="row">
						<span class="mono ellipsis" title={`${row.kind === 'USER' ? 'uid' : 'gid'} ${row.id}`}>{row.name ?? `${row.id} (unknown)`}</span>
						<span>{formatBytes(row.used)}</span>
						<span class={fillClass(row)}>{row.quota === null ? 'none' : `${formatBytes(row.quota)} · ${Math.round((quotaFill(row) ?? 0) * 100)}%`}</span>
						<span class="acts">
							<button type="button" class="link" onclick={() => pick(row)} disabled={busy}>{row.quota === null ? 'Set…' : 'Change…'}</button>
							{#if row.quota !== null}<button type="button" class="link bad" onclick={() => (removing = row)} disabled={busy}>Remove…</button>{/if}
						</span>
					</div>
				{:else}
					<div class="empty muted">Nobody owns anything here yet.</div>
				{/each}
			</div>
			{#if shown.more > 0}<p class="muted small">{shown.more} more without a quota are not listed: type the name below to set one.</p>{/if}
		{/if}

		{#if removing}
			<div class="confirm" role="alert">
				<p>Remove the quota of <strong>{removing.name ?? removing.id}</strong> ({formatBytes(removing.quota)})? They may then own any amount of this dataset again.</p>
				<div class="buttons">
					<button type="button" onclick={() => (removing = null)} disabled={busy}>Keep it</button>
					<button type="button" class="danger" disabled={busy} onclick={() => void send({ action: 'quota-remove', kind, id: String(removing!.id) }, `Removed the quota of {who}.`)}>{busy ? 'Removing…' : 'Remove quota'}</button>
				</div>
			</div>
		{/if}

		<form onsubmit={submit}>
			<strong class="small">Set a {kind === 'USER' ? 'user' : 'group'} quota</strong>
			<label>
				<span>{kind === 'USER' ? 'User' : 'Group'} <span class="muted">(name or {kind === 'USER' ? 'uid' : 'gid'})</span></span>
				<input type="text" bind:value={who} list="quota-names" autocomplete="off" spellcheck="false" />
				<datalist id="quota-names">{#each kind === 'USER' ? names.users : names.groups as n (n.name)}<option value={n.name}>{n.hint}</option>{/each}</datalist>
			</label>
			<div class="size">
				<label>
					<span>Quota</span>
					<input type="text" inputmode="decimal" bind:value={amount} autocomplete="off" aria-label="Quota amount" />
				</label>
				<select bind:value={unit} aria-label="Unit">{#each ZVOL_UNITS as u (u)}<option value={u}>{u}</option>{/each}</select>
			</div>
			{#if target && bytes && bytes < target.used}
				<p class="muted small" role="status">{target.name ?? target.id} already owns {formatBytes(target.used)}, more than this: nothing is deleted, they just can't write more until they free space.</p>
			{/if}
			{#if message}<p class="error" role="alert">{message}</p>{/if}
			{#if note}<p class="ok-text" role="status">{note}</p>{/if}
			<div class="buttons">
				<span class="spacer"></span>
				<button type="button" onclick={onclose} disabled={busy}>Close</button>
				<button type="submit" class="primary" disabled={busy || !!problem} title={problem ?? undefined}>{busy ? 'Saving…' : 'Set quota'}</button>
			</div>
		</form>
	</div>
</dialog>

<style>
	dialog {
		width: min(640px, calc(100vw - 2rem));
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--panel);
		color: var(--text);
	}
	dialog::backdrop {
		background: #0007;
	}
	.wrap {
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
	p {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.tabs {
		display: flex;
		gap: 0.4rem;
	}
	.tabs .on {
		background: var(--accent);
		color: var(--bg);
		border-color: var(--accent);
	}
	.table {
		border: 1px solid var(--border);
		border-radius: 8px;
		max-height: 16rem;
		overflow: auto;
	}
	.row {
		display: grid;
		grid-template-columns: minmax(0, 1.4fr) 6rem minmax(0, 1.2fr) auto;
		gap: 0.6rem;
		align-items: center;
		padding: 0.4rem 0.7rem;
		border-bottom: 1px solid var(--border);
		font-size: 0.85rem;
	}
	.row:last-child {
		border-bottom: none;
	}
	.head {
		position: sticky;
		top: 0;
		background: var(--panel-2);
		font-weight: 600;
		font-size: 0.78rem;
	}
	.ellipsis {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.acts {
		display: flex;
		gap: 0.3rem;
	}
	.near {
		color: var(--warn, #b7791f);
	}
	.full {
		color: var(--bad);
	}
	.empty {
		padding: 0.8rem;
	}
	.confirm {
		display: grid;
		gap: 0.5rem;
		padding: 0.7rem;
		border: 1px solid var(--bad);
		border-radius: 8px;
	}
	form {
		display: grid;
		gap: 0.6rem;
		padding-top: 0.6rem;
		border-top: 1px solid var(--border);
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
	.size {
		display: flex;
		gap: 0.5rem;
		align-items: end;
	}
	.size label {
		flex: 1;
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
		opacity: 0.5;
		cursor: default;
	}
	.link {
		border: none;
		background: none;
		padding: 0.1rem 0.3rem;
		font-size: 0.82rem;
		color: var(--accent);
	}
	.link.bad {
		color: var(--bad);
	}
	.primary {
		background: var(--accent);
		color: var(--bg);
		border-color: var(--accent);
	}
	.danger {
		background: var(--bad);
		color: var(--bg);
		border-color: var(--bad);
	}
	.error {
		color: var(--bad);
	}
	.ok-text {
		color: var(--ok, inherit);
	}
</style>
