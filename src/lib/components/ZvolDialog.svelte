<script lang="ts">
	import { CHOICES, type DatasetDetail } from '#lib/datasets.ts';
	import { formatBytes } from '#lib/format.ts';
	import { postJson } from '#lib/write.ts';
	import { BLOCK_SIZE_TEXT, joinVolumeSize, MIN_ZVOL, splitVolumeSize, ZVOL_BLOCK_SIZES, ZVOL_UNITS, zvolFitProblem, zvolSizeProblem, type ZvolUnit, type ZvolUsage } from '#lib/zvol.ts';

	interface Props {
		/** The volume to look at, or null to make one inside `parent`. */
		name: string | null;
		parent?: string;
		onclose: () => void;
	}

	let { name, parent = '', onclose }: Props = $props();

	// svelte-ignore state_referenced_locally
	const creating = name === null;

	let dialog: HTMLDialogElement | undefined = $state();
	let busy = $state(false);
	let message = $state<string | null>(null);
	let note = $state<string | null>(null);
	let loadError = $state<string | null>(null);

	// New volume
	// svelte-ignore state_referenced_locally
	let parentName = $state(parent);
	let childName = $state('');
	let amount = $state('');
	let unit = $state<ZvolUnit>('GiB');
	let blockSize = $state('');
	let thin = $state(false);
	let comments = $state('');
	let compression = $state('INHERIT');
	let parents = $state<string[]>([]);
	/** What the chosen parent has left for data, to say in advance when a full-size volume won't fit. */
	let parentFree = $state<number | null>(null);

	// Existing volume
	let detail = $state<DatasetDetail | null>(null);
	let usage = $state<ZvolUsage | null>(null);
	let growAmount = $state('');
	let growUnit = $state<ZvolUnit>('GiB');
	let confirmingDelete = $state(false);
	let typed = $state('');

	const bytes = $derived(joinVolumeSize(amount, unit));
	const blockBytes = $derived(blockSize === '' ? null : Number(blockSize));

	/** Why Create is off, or null. */
	const createProblem = $derived.by(() => {
		if (!parentName.trim()) return 'Say which dataset it goes in.';
		if (!childName.trim()) return 'Give the volume a name.';
		if (bytes === undefined || bytes === null) return 'Give the size, a number like 100.';
		const p = zvolSizeProblem(bytes, blockBytes);
		if (p) return p;
		return zvolFitProblem(bytes, parentFree, thin, formatBytes);
	});

	const growBytes = $derived(joinVolumeSize(growAmount, growUnit));
	const growProblem = $derived.by(() => {
		const now = detail?.volume?.size ?? null;
		if (now === null) return 'The current size is not known.';
		if (growBytes === undefined || growBytes === null) return 'Give the new size, a number like 200.';
		if (growBytes <= now) return `Only larger than ${formatBytes(now)}: a smaller volume cuts the end off the disk.`;
		return zvolSizeProblem(growBytes, detail?.volume?.blockSize ?? null);
	});

	/** Why the volume can't be deleted from here (null: it can). */
	const deleteProblem = $derived.by(() => {
		const d = detail;
		if (!d) return 'Loading…';
		if (d.snapshots > 0) return `It has ${d.snapshots} snapshot${d.snapshots === 1 ? '' : 's'}. Delete those first (Snapshots page).`;
		if (d.attachments.length) return `It is in use: ${d.attachments.map((a) => `${a.type.toLowerCase()} ${a.names.slice(0, 3).join(', ')}`).join('; ')}.`;
		if (!usage) return 'Checking what uses it…';
		if (usage.usedBy.length) return `It is in use: ${usage.usedBy.join('; ')}. Remove that first.`;
		if (usage.unknown.length) return `Could not check whether ${usage.unknown.join(' or ')} uses it.`;
		return null;
	});

	async function load() {
		if (name === null) return;
		try {
			const [res, u] = await Promise.all([fetch(`/api/datasets/item?name=${encodeURIComponent(name)}`), fetch(`/api/zvols?name=${encodeURIComponent(name)}`)]);
			const body = await res.json().catch(() => null);
			if (!res.ok) throw new Error(body?.message ?? `HTTP ${res.status}`);
			detail = body as DatasetDetail;
			if (detail.type !== 'VOLUME') throw new Error(`${name} is not a volume.`);
			const split = splitVolumeSize(detail.volume?.size ?? null);
			growAmount = split.amount;
			growUnit = split.unit;
			usage = u.ok ? ((await u.json()) as { usage: ZvolUsage }).usage : { usedBy: [], unknown: ['iSCSI', 'NVMe-oF'] };
		} catch (err) {
			loadError = (err as Error).message;
		}
	}

	async function loadParents() {
		try {
			const r = await fetch('/api/datasets?limit=500');
			const d = (r.ok ? await r.json() : null) as { rows?: Array<{ name?: unknown; type?: unknown; available?: unknown }> } | null;
			parents = (d?.rows ?? []).filter((x) => x.type === 'FILESYSTEM').map((x) => String(x.name));
		} catch {
			parents = [];
		}
	}

	// What is left under the parent that was typed (only once it is one of the names listed).
	let freeFor = '';
	$effect(() => {
		const p = parentName.trim();
		if (!creating || p === freeFor || !parents.includes(p)) return;
		freeFor = p;
		parentFree = null;
		void fetch(`/api/datasets/item?name=${encodeURIComponent(p)}`)
			.then((r) => (r.ok ? r.json() : null))
			.then((d: DatasetDetail | null) => {
				if (freeFor === p) parentFree = d?.available ?? null;
			})
			.catch(() => {});
	});

	async function send(body: Record<string, unknown>): Promise<boolean> {
		busy = true;
		message = null;
		const result = await postJson('/api/zvols', body);
		busy = false;
		if (!result.ok) {
			message = result.message;
			return false;
		}
		return true;
	}

	async function create(e: SubmitEvent) {
		e.preventDefault();
		if (createProblem || bytes === null || bytes === undefined) return;
		const body: Record<string, unknown> = { action: 'zvol-create', parent: parentName.trim(), name: childName.trim(), size: bytes, sparse: thin };
		if (blockBytes !== null) body.blockSize = blockBytes;
		if (comments.trim()) body.comments = comments.trim();
		if (compression !== 'INHERIT') body.compression = compression;
		if (await send(body)) onclose();
	}

	async function grow(e: SubmitEvent) {
		e.preventDefault();
		if (growProblem || !growBytes) return;
		if (await send({ action: 'zvol-grow', name, size: growBytes })) {
			note = `${name} is now ${formatBytes(growBytes)}. The machine that uses the disk has to rescan it and grow its partition and filesystem before it can use the new space.`;
			await load();
		}
	}

	async function remove() {
		if (await send({ action: 'zvol-delete', name, confirm: typed })) onclose();
	}

	$effect(() => {
		dialog?.showModal();
		if (creating) void loadParents();
		else void load();
	});

	// svelte-ignore state_referenced_locally
	const title = creating ? 'New volume' : `Volume ${name}`;
</script>

<dialog bind:this={dialog} oncancel={onclose} aria-labelledby="zvol-title">
	<div class="body">
		<h2 id="zvol-title">{title}</h2>

		{#if creating}
			<form onsubmit={create}>
				<p class="muted small">A volume is a disk for something else to use: an iSCSI extent, an NVMe-oF namespace or a virtual machine. It holds blocks, not files, so it is not on the Files page.</p>
				<label>
					Inside
					<input type="text" bind:value={parentName} required list="zvol-parents" placeholder="pool/dataset" autocomplete="off" spellcheck="false" />
					<datalist id="zvol-parents">
						{#each parents as n (n)}<option value={n}></option>{/each}
					</datalist>
				</label>
				<label>
					Name
					<input type="text" bind:value={childName} required maxlength="128" autocomplete="off" spellcheck="false" />
				</label>
				<div class="sizefield">
					<label for="zvol-size">Size <span class="muted">(at least {formatBytes(MIN_ZVOL)})</span></label>
					<div class="size">
						<input id="zvol-size" type="text" inputmode="decimal" bind:value={amount} placeholder="100" autocomplete="off" spellcheck="false" />
						<select bind:value={unit} aria-label="Size: unit">
							{#each ZVOL_UNITS as u (u)}<option value={u}>{u}</option>{/each}
						</select>
					</div>
				</div>
				<label class="check">
					<input type="checkbox" bind:checked={thin} />
					Thin: take space only as data is written
				</label>
				<p class="muted small hint">
					{#if thin}The pool can run out of space under the disk's feet if it is promised more than it has. Keep an eye on the Space page.
					{:else}The whole size is set aside now, so the disk can never run out of pool space.{/if}
				</p>
				<div class="grid">
					<label>
						Block size
						<select bind:value={blockSize}>
							<option value="">Default (16 KiB)</option>
							{#each ZVOL_BLOCK_SIZES as b (b)}<option value={String(b)}>{BLOCK_SIZE_TEXT[b].replace('K', ' KiB')}</option>{/each}
						</select>
					</label>
					<label>
						Compression
						<select bind:value={compression}>
							{#each CHOICES.compression as value (value)}<option {value}>{value === 'INHERIT' ? 'Inherit from the parent' : value}</option>{/each}
						</select>
					</label>
				</div>
				<label>
					Comment <span class="muted">(optional)</span>
					<input type="text" bind:value={comments} maxlength="1024" />
				</label>
				{#if message}<p class="error" role="alert">{message}</p>{/if}
				{#if createProblem}<p class="muted small" role="status">Not ready: {createProblem}</p>{/if}
				<div class="buttons">
					<span class="spacer"></span>
					<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
					<button type="submit" class="primary" disabled={busy || !!createProblem}>{busy ? 'Creating…' : 'Create volume'}</button>
				</div>
				<p class="muted small">Encryption and other settings are in the TrueNAS UI. To use the volume, make an extent on the iSCSI page or a namespace on the NVMe-oF page.</p>
			</form>
		{:else if !detail}
			<p class={loadError ? 'error' : 'muted'}>{loadError ?? 'Loading…'}</p>
			<div class="buttons"><span class="spacer"></span><button type="button" onclick={onclose}>Close</button></div>
		{:else}
			<p class="facts muted">
				{detail.volume?.size ? formatBytes(detail.volume.size) : 'size unknown'} · {detail.volume?.sparse ? 'thin' : 'full size'}{detail.volume?.blockSize ? ` · ${formatBytes(detail.volume.blockSize)} blocks` : ''}
				· {detail.used !== null ? `${formatBytes(detail.used)} used` : ''}
				· {detail.snapshots} snapshot{detail.snapshots === 1 ? '' : 's'}
			</p>
			{#if usage?.usedBy.length}<p class="facts">Used by {usage.usedBy.join('; ')}.</p>{/if}

			{#if detail.locked}
				<p class="muted">This volume is locked (encrypted); unlock it in TrueNAS first.</p>
			{:else}
				<form onsubmit={grow} class="section">
					<strong>Make it larger</strong>
					<div class="size">
						<input type="text" inputmode="decimal" bind:value={growAmount} autocomplete="off" spellcheck="false" aria-label="New size" />
						<select bind:value={growUnit} aria-label="New size: unit">
							{#each ZVOL_UNITS as u (u)}<option value={u}>{u}</option>{/each}
						</select>
					</div>
					<p class="muted small">Only larger: a smaller volume would cut the end off the disk and whatever is stored there. A machine using the disk must rescan it and grow its filesystem to use the new space.</p>
					<div class="buttons">
						<button type="submit" class="primary" disabled={busy || !!growProblem}>{busy ? 'Working…' : 'Make larger'}</button>
						{#if growProblem && growAmount !== splitVolumeSize(detail.volume?.size ?? null).amount}<span class="muted small">{growProblem}</span>{/if}
					</div>
				</form>
			{/if}

			{#if note}<p class="small ok-text" role="status">{note}</p>{/if}
			{#if message}<p class="error" role="alert">{message}</p>{/if}

			{#if confirmingDelete}
				<div class="confirm" role="alert">
					<p><strong>Delete {detail.name}?</strong> Everything on this disk is removed{detail.used ? ` (${formatBytes(detail.used)} used)` : ''}. This can't be undone, and it has no snapshots to bring it back from.</p>
					<label>
						Type the name to confirm
						<input type="text" bind:value={typed} autocomplete="off" spellcheck="false" placeholder={detail.name} />
					</label>
					<div class="buttons">
						<button type="button" onclick={() => ((confirmingDelete = false), (typed = ''))} disabled={busy}>Keep it</button>
						<button type="button" class="danger" onclick={remove} disabled={busy || typed !== detail.name}>{busy ? 'Deleting…' : 'Delete volume'}</button>
					</div>
				</div>
			{:else}
				<div class="buttons">
					<button type="button" class="danger-link" onclick={() => (confirmingDelete = true)} disabled={busy || !!deleteProblem} title={deleteProblem ?? undefined}>Delete…</button>
					<span class="spacer"></span>
					<button type="button" onclick={onclose} disabled={busy}>Close</button>
				</div>
				{#if deleteProblem}<p class="muted small">Can't delete: {deleteProblem}</p>{/if}
			{/if}
		{/if}
	</div>
</dialog>

<style>
	dialog {
		width: min(560px, calc(100vw - 2rem));
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--panel);
		color: var(--text);
	}
	dialog::backdrop {
		background: #0007;
	}
	.body,
	form {
		display: grid;
		gap: 0.8rem;
	}
	.body {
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
	.sizefield {
		display: grid;
		gap: 0.3rem;
	}
	.sizefield > label {
		display: block;
	}
	.size {
		display: grid;
		grid-template-columns: 1fr auto;
		gap: 0.4rem;
	}
	.grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.8rem;
	}
	.check {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-weight: 400;
	}
	.hint {
		margin-top: -0.4rem;
	}
	.section {
		padding: 0.7rem 0.8rem;
		border: 1px solid var(--border);
		border-radius: 6px;
		background: var(--panel-2);
		font-size: 0.85rem;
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
	.danger-link {
		border: none;
		background: none;
		padding-left: 0;
		padding-right: 0.4rem;
		color: var(--bad);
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
	.ok-text {
		color: var(--ok);
	}
	.small {
		margin: 0;
		font-size: 0.78rem;
		overflow-wrap: anywhere;
	}
</style>
