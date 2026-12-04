<script lang="ts">
	import { getLive } from '#lib/live.svelte.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		/** The item's path in the files root. */
		path: string;
		isDir: boolean;
		/** Called after a change went through, so the listing is read again. */
		onchanged: () => void;
	}
	let { path, isDir, onchanged }: Props = $props();

	const live = getLive();

	interface Info {
		mode?: string;
		uid?: number | null;
		gid?: number | null;
		user?: string | null;
		group?: string | null;
		blocked?: string | null;
		message?: string;
	}

	let info = $state<Info | null>(null);
	let loadError = $state<string | null>(null);
	let bits = $state<boolean[]>(Array(9).fill(false));
	let user = $state('');
	let group = $state('');
	let recursive = $state(false);
	let confirming = $state(false);
	let busy = $state(false);
	let message = $state<{ tone: 'ok' | 'bad'; text: string } | null>(null);

	const ROWS = ['Owner', 'Group', 'Others'];
	const COLS = ['Read', 'Write', 'Execute'];

	const octal = $derived(
		[0, 1, 2]
			.map((r) => (bits[r * 3] ? 4 : 0) + (bits[r * 3 + 1] ? 2 : 0) + (bits[r * 3 + 2] ? 1 : 0))
			.join('')
	);
	const canWrite = $derived(live.connection.writes.enabled);
	const blockedBy = $derived(info?.blocked ?? (canWrite ? null : (live.connection.writes.reason ?? 'Changes are off.')));

	function fill(i: Info) {
		info = i;
		const mode = i.mode ?? '000';
		bits = Array.from({ length: 9 }, (_, n) => (Number(mode[Math.floor(n / 3)]) & (4 >> n % 3)) !== 0);
		user = i.user ?? String(i.uid ?? '');
		group = i.group ?? String(i.gid ?? '');
	}

	async function load() {
		try {
			const res = await fetch(`/api/files/info?path=${encodeURIComponent(path)}`);
			const body = await res.json().catch(() => null);
			if (!res.ok) throw new Error(body?.message ?? `HTTP ${res.status}`);
			fill(body as Info);
		} catch (err) {
			loadError = (err as Error).message;
		}
	}

	$effect(() => {
		void load();
	});

	function setOctal(text: string) {
		if (!/^[0-7]{3}$/.test(text)) return;
		bits = Array.from({ length: 9 }, (_, n) => (Number(text[Math.floor(n / 3)]) & (4 >> n % 3)) !== 0);
	}

	/** Only what differs from now. */
	function changes(): Record<string, unknown> {
		const out: Record<string, unknown> = {};
		if (info?.mode !== octal) out.mode = octal;
		if (user.trim() && user.trim() !== (info?.user ?? String(info?.uid ?? ''))) out.user = user.trim();
		if (group.trim() && group.trim() !== (info?.group ?? String(info?.gid ?? ''))) out.group = group.trim();
		return out;
	}

	const pending = $derived(Object.keys(changes()).length > 0);

	async function waitForJob(id: number): Promise<{ ok: boolean; text: string }> {
		const deadline = Date.now() + 10 * 60_000;
		let seen = false;
		const started = Date.now();
		while (Date.now() < deadline) {
			const job = live.jobs.find((j) => Number(j.id) === id);
			if (job) {
				seen = true;
				if (job.state === 'SUCCESS') return { ok: true, text: 'Changed.' };
				if (job.state === 'FAILED' || job.state === 'ABORTED') return { ok: false, text: typeof job.error === 'string' && job.error.trim() ? job.error.trim() : `The change ${String(job.state).toLowerCase()}.` };
			} else if (!seen && Date.now() - started > 20_000) {
				return { ok: true, text: 'Started. Follow it in the jobs tray.' };
			}
			await new Promise((r) => setTimeout(r, 400));
		}
		return { ok: true, text: 'Still running. Follow it in the jobs tray.' };
	}

	async function apply() {
		confirming = false;
		const body = { path, ...changes(), ...(recursive && isDir ? { recursive: true } : {}) };
		busy = true;
		message = null;
		const r = await postJson<{ jobId: number | null }>('/api/files/permissions', body);
		if (!r.ok) {
			busy = false;
			message = { tone: 'bad', text: r.message };
			return;
		}
		const done = r.data.jobId === null ? { ok: true, text: 'Changed.' } : await waitForJob(r.data.jobId);
		busy = false;
		message = { tone: done.ok ? 'ok' : 'bad', text: done.text };
		recursive = false;
		await load();
		onchanged();
	}

	function submit(e: SubmitEvent) {
		e.preventDefault();
		if (!pending || busy || blockedBy) return;
		if (recursive && isDir) confirming = true;
		else void apply();
	}
</script>

<section class="perm" aria-label="Permissions">
	<h3>Permissions</h3>
	{#if loadError}
		<p class="bad">{loadError}</p>
	{:else if !info}
		<p class="muted">Loading…</p>
	{:else if info.mode === undefined}
		<p class="muted">{info.blocked}</p>
	{:else}
		<form onsubmit={submit}>
			<div class="grid" role="group" aria-label="Unix permissions">
				<span></span>
				{#each COLS as c (c)}<span class="head">{c}</span>{/each}
				{#each ROWS as row, r (row)}
					<span class="head left">{row}</span>
					{#each COLS as c, k (c)}
						<input type="checkbox" bind:checked={bits[r * 3 + k]} disabled={!!blockedBy || busy} aria-label="{row} {c.toLowerCase()}" />
					{/each}
				{/each}
			</div>
			<div class="fields">
				<label>
					Mode
					<input type="text" class="mono" value={octal} maxlength="3" inputmode="numeric" spellcheck="false" disabled={!!blockedBy || busy} oninput={(e) => setOctal(e.currentTarget.value)} />
				</label>
				<label>
					Owner
					<input type="text" bind:value={user} spellcheck="false" autocomplete="off" disabled={!!blockedBy || busy} placeholder="name or uid" />
				</label>
				<label>
					Group
					<input type="text" bind:value={group} spellcheck="false" autocomplete="off" disabled={!!blockedBy || busy} placeholder="name or gid" />
				</label>
			</div>
			{#if isDir}
				<label class="check"><input type="checkbox" bind:checked={recursive} disabled={!!blockedBy || busy} /> Apply to everything inside (this dataset only)</label>
			{/if}
			{#if blockedBy}<p class="muted note">{blockedBy}</p>{/if}
			{#if message}<p class={message.tone === 'ok' ? 'ok' : 'bad'} role="status">{message.text}</p>{/if}

			{#if confirming}
				<div class="confirm" role="alert">
					<p>Apply to <strong>everything inside</strong> this folder? Every file and folder in it (within this dataset) gets these settings. That can't be undone.</p>
					<div class="buttons">
						<button type="button" onclick={() => (confirming = false)}>Cancel</button>
						<button type="button" class="solid" onclick={() => void apply()}>Apply to all</button>
					</div>
				</div>
			{:else}
				<div class="buttons">
					<button type="submit" class="primary" disabled={!pending || busy || !!blockedBy}>{busy ? 'Working…' : 'Apply'}</button>
				</div>
			{/if}
		</form>
	{/if}
</section>

<style>
	.perm {
		display: grid;
		gap: 0.6rem;
		padding-top: 0.8rem;
		border-top: 1px solid var(--border);
	}
	h3 {
		margin: 0;
		font-size: 0.85rem;
		text-transform: none;
		letter-spacing: 0;
		color: var(--text);
	}
	form {
		display: grid;
		gap: 0.7rem;
	}
	.grid {
		display: grid;
		grid-template-columns: 5rem repeat(3, 4.5rem);
		gap: 0.3rem 0.4rem;
		align-items: center;
		justify-items: center;
		font-size: 0.8rem;
	}
	.head {
		color: var(--muted);
	}
	.head.left {
		justify-self: start;
	}
	.fields {
		display: grid;
		grid-template-columns: 5rem 1fr 1fr;
		gap: 0.6rem;
	}
	label {
		display: grid;
		gap: 0.25rem;
		font-size: 0.8rem;
		font-weight: 600;
	}
	.fields input {
		font: inherit;
		font-weight: 400;
		color: inherit;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.35rem 0.5rem;
		min-width: 0;
	}
	.check {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-weight: 400;
	}
	p {
		margin: 0;
		font-size: 0.82rem;
		overflow-wrap: anywhere;
	}
	.ok {
		color: var(--ok, #2f9e6b);
	}
	.bad {
		color: var(--bad);
	}
	.confirm {
		display: grid;
		gap: 0.5rem;
		padding: 0.7rem;
		border-radius: 6px;
		border: 1px solid color-mix(in srgb, var(--bad) 40%, transparent);
		background: color-mix(in srgb, var(--bad) 8%, transparent);
	}
	.buttons {
		display: flex;
		justify-content: flex-end;
		gap: 0.5rem;
	}
	button {
		font: inherit;
		font-size: 0.85rem;
		padding: 0.35rem 0.9rem;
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
	.primary {
		background: var(--accent);
		border-color: var(--accent);
		color: #fff;
	}
	.solid {
		background: var(--bad);
		border-color: var(--bad);
		color: #fff;
	}
</style>
