<script lang="ts">
	import { href } from '#lib/href.ts';
	import { invalidateAll } from '$app/navigation';
	import { formatBytes, formatDateTime, formatDuration, formatPercent, formatRelative } from '#lib/format.ts';
	import { poolTone, usageTone, type Tone } from '#lib/status.ts';
	import { ashiftText, describeVdev, leaves, scanText, scrubScheduleText, VDEV_ROLES, type VdevRole, type ZfsPool, type ZfsVdev } from '#lib/zfs.ts';
	import { vdevActions, type EditAction } from '#lib/pool-edit.ts';
	import PoolCreate from '#lib/components/PoolCreate.svelte';
	import PoolEdit from '#lib/components/PoolEdit.svelte';
	import ScrubScheduleEditor from '#lib/components/ScrubScheduleEditor.svelte';
	import { getLive } from '#lib/live.svelte.ts';
	import { getViewer } from '#lib/viewer.ts';
	import { postJson } from '#lib/write.ts';
	import { onMount } from 'svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let loading = $state(false);

	const live = getLive();
	const viewer = getViewer();
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);

	// --- scrub: start or stop, after a confirmation. The server checks the pool's state again. ---
	let scrubAsk = $state<{ pool: string; action: 'START' | 'STOP' } | null>(null);
	let scrubBusy = $state(false);
	let scrubNote = $state<{ pool: string; ok: boolean; text: string } | null>(null);

	async function scrub(): Promise<void> {
		if (!scrubAsk) return;
		const { pool, action } = scrubAsk;
		scrubBusy = true;
		const r = await postJson('/api/zfs/scrub', { pool, action });
		scrubBusy = false;
		scrubAsk = null;
		scrubNote = r.ok
			? { pool, ok: true, text: action === 'START' ? 'Scrub started. It runs in the background: watch it in the job tray or here.' : 'Stopping the scrub…' }
			: { pool, ok: false, text: r.message };
		if (r.ok) setTimeout(() => void refresh(), 2500);
	}

	// --- upgrading a pool's ZFS feature flags: one way, so the pool's name is typed and a tick is needed. The server checks the pool again. ---
	let upgradeAsk = $state<{ pool: string; confirm: string; oneWay: boolean } | null>(null);
	let upgradeBusy = $state(false);
	let upgradeNote = $state<{ pool: string; ok: boolean; text: string } | null>(null);

	async function upgrade(): Promise<void> {
		if (!upgradeAsk) return;
		const { pool, confirm, oneWay } = upgradeAsk;
		upgradeBusy = true;
		const r = await postJson('/api/zfs/pool-upgrade', { pool, confirm, acceptOneWay: oneWay });
		upgradeBusy = false;
		if (r.ok) upgradeAsk = null;
		upgradeNote = r.ok ? { pool, ok: true, text: 'The pool now has every ZFS feature enabled.' } : { pool, ok: false, text: r.message };
		if (r.ok) void refresh();
	}

	// --- the scrub schedule: when TrueNAS scrubs the pool by itself ---
	let scheduleOpen = $state<string | null>(null);

	// --- a new pool: the form reads the free disks and the server checks everything again ---
	let creating = $state(false);
	let createNote = $state<string | null>(null);
	async function afterCreate(message: string): Promise<void> {
		creating = false;
		createNote = message;
		// the job takes a little while: look again a few times so the new pool shows up
		for (let i = 0; i < 8; i++) {
			await new Promise((r) => setTimeout(r, 5000));
			await refresh();
		}
	}

	// --- changing an existing pool: add disks, replace, offline/online, attach/detach, remove, automatic TRIM. The form reads the free disks; the server checks everything again. ---
	let editing = $state<{ pool: string; action: EditAction; guid?: string } | null>(null);
	let editNote = $state<{ pool: string; text: string } | null>(null);
	const ACTION_LABEL: Record<string, string> = { replace: 'Replace…', offline: 'Take offline…', online: 'Bring online…', attach: 'Attach disk…', detach: 'Detach…', remove: 'Remove…' };
	function canEdit(p: ZfsPool): boolean {
		return canWrite && (p.status === 'ONLINE' || p.status === 'DEGRADED');
	}
	async function afterEdit(pool: string, message: string): Promise<void> {
		editing = null;
		editNote = { pool, text: message };
		// the change may be a job: look again a few times so the layout catches up
		for (let i = 0; i < 6; i++) {
			await new Promise((r) => setTimeout(r, 4000));
			await refresh();
		}
	}

	const scanning = $derived(!!data.zfs?.pools.some((p) => p.scan?.state === 'SCANNING'));
	// While a scrub or resilver runs, keep its progress current.
	$effect(() => {
		if (!scanning) return;
		const timer = setInterval(() => void refresh(), 30_000);
		return () => clearInterval(timer);
	});

	async function refresh(): Promise<void> {
		loading = true;
		try {
			await invalidateAll();
		} finally {
			loading = false;
		}
	}

	function usage(p: ZfsPool): number {
		return p.size ? (p.allocated ?? 0) / p.size : 0;
	}

	function vdevTone(status: string): Tone {
		if (status === 'ONLINE' || status === 'AVAIL' || status === 'INUSE') return 'ok';
		if (status === 'DEGRADED' || status === 'OFFLINE') return 'warn';
		return 'bad';
	}

	function tempTone(c: number | null): string {
		return c === null ? '' : c >= 60 ? 'bad' : c >= 50 ? 'warn' : '';
	}

	function errors(v: ZfsVdev): number {
		return v.readErrors + v.writeErrors + v.checksumErrors;
	}

	function facts(p: ZfsPool): Array<[string, string]> {
		const data = p.groups.find((g) => g.role === 'data')?.vdevs ?? [];
		const rows: Array<[string, string]> = [
			['Mountpoint', p.path ?? '–'],
			['Status code', p.statusCode ?? '–'],
			['Free space fragmentation', p.fragmentation === null ? '–' : `${p.fragmentation}%`],
			['Sector size (ashift)', ashiftText(data.flatMap((v) => (v.ashift ? [v.ashift] : leaves([v]).map((l) => l.ashift))))],
			['Automatic TRIM', p.autotrim],
			['Dedup table', p.dedupTableSize ? `${formatBytes(p.dedupTableSize)}${p.dedupTableQuota ? ` (quota ${p.dedupTableQuota})` : ''}` : `none${p.dedupTableQuota ? ` (quota ${p.dedupTableQuota})` : ''}`],
			['Being freed', p.freeing ? formatBytes(p.freeing) : 'nothing'],
			['Expanding', p.expanding ? 'yes' : 'no'],
			['GUID', p.guid]
		];
		return rows;
	}

	const zfs = $derived(data.zfs);

	// --- each pool is a short summary until it is opened; the open ones are remembered in this browser ---
	const OPEN_KEY = 'remora.zfs.open';
	let openPools = $state<string[]>([]);
	const isOpen = (name: string): boolean => openPools.includes(name);

	function remember(): void {
		try {
			localStorage.setItem(OPEN_KEY, JSON.stringify(openPools));
		} catch {
			/* private mode: the choice just isn't kept */
		}
	}

	function toggle(name: string): void {
		openPools = isOpen(name) ? openPools.filter((n) => n !== name) : [...openPools, name];
		remember();
	}

	function setAll(open: boolean): void {
		openPools = open ? (zfs?.pools.map((p) => p.name) ?? []) : [];
		remember();
	}

	onMount(() => {
		try {
			const saved = JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]');
			if (Array.isArray(saved)) openPools = saved.filter((n): n is string => typeof n === 'string');
		} catch {
			/* ignore a damaged value */
		}
		// a link to #pool-<name> opens that pool
		const target = decodeURIComponent(location.hash).match(/^#pool-(.+)$/)?.[1];
		if (target && !openPools.includes(target)) openPools = [...openPools, target];
	});

	/** What the closed view says about a pool, besides its health and fill: layout, disks, last scan, scrub schedule. */
	function summary(p: ZfsPool): string[] {
		const data = p.groups.find((g) => g.role === 'data')?.vdevs ?? [];
		const disks = leaves(p.groups.flatMap((g) => g.vdevs)).length;
		const layout = data.length === 1 ? describeVdev(data[0]!) : data.length > 1 ? `${data.length} groups` : '';
		const temps = leaves(p.groups.flatMap((g) => g.vdevs)).flatMap((l) => (l.disk?.temperature != null ? [l.disk.temperature] : []));
		return [
			...(layout ? [layout] : []),
			// describeVdev already counts the disks of a single group
			...(disks && data.length !== 1 ? [`${disks} disk${disks === 1 ? '' : 's'}`] : []),
			`last scan: ${scanText(p.scan)}`,
			`scrub: ${scrubScheduleText(p.scrub)}`,
			...(temps.length ? [`hottest disk ${Math.max(...temps)} °C`] : [])
		];
	}
</script>

<header class="page-head">
	<div>
		<h1>ZFS</h1>
		<p class="muted small">Pool status and settings, read from the server.</p>
	</div>
	<div class="actions">
		{#if zfs && zfs.pools.length > 1}
			{#if zfs.pools.every((p) => isOpen(p.name))}
				<button type="button" onclick={() => setAll(false)}>Collapse all</button>
			{:else}
				<button type="button" onclick={() => setAll(true)}>Expand all</button>
			{/if}
		{/if}
		{#if zfs}<span class="muted small" title={formatDateTime(zfs.readAt)}>Read {formatRelative(zfs.readAt)}</span>{/if}
		{#if canWrite && !creating}<button type="button" onclick={() => ((creating = true), (createNote = null))}>Create pool…</button>{/if}
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

{#if creating}
	<PoolCreate onclose={() => (creating = false)} ondone={(m) => void afterCreate(m)} />
{/if}
{#if createNote}<p class="small muted" role="status">{createNote}</p>{/if}

{#if data.problem}
	<p class="panel error" role="alert">Could not read the pools: {data.problem}</p>
{:else if zfs}
	{#if zfs.problems.length}
		<div class="panel warn-box" role="status">
			<strong>Some details could not be read:</strong>
			<ul>{#each zfs.problems as p (p)}<li>{p}</li>{/each}</ul>
		</div>
	{/if}

	{#each zfs.pools as pool (pool.guid || pool.name)}
		{@const used = usage(pool)}
		{@const open = isOpen(pool.name)}
		{@const left = live.pools.find((p) => p.name === pool.name)?.usable_left}
		<article class="panel pool" id="pool-{pool.name}">
			<div class="head">
				<button type="button" class="toggle" class:open aria-expanded={open} aria-controls="pool-body-{pool.name}" aria-label="{open ? 'Hide' : 'Show'} the details of {pool.name}" title="{open ? 'Show less' : 'Show everything'}" onclick={() => toggle(pool.name)}>
					<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
				</button>
				<h2>{pool.name}</h2>
				<span class="badge {poolTone(pool.status, pool.healthy)}">{pool.status}</span>
				{#if pool.scan?.state === 'SCANNING'}<span class="badge info">{pool.scan.kind.toLowerCase()} {pool.scan.percentage !== null ? `${pool.scan.percentage.toFixed(0)}%` : 'running'}</span>{/if}
				<span class="spacer"></span>
				<span class="muted num" title="Raw disk space counts the parity disks; what can be written is less">
					{#if left !== undefined && left !== null}<strong class="left"><a href={href(`/space#pool-${pool.name}`)}>{formatBytes(left)} left for data</a></strong>{' · '}{/if}{formatBytes(pool.allocated)} of {formatBytes(pool.size)} raw{left !== undefined && left !== null ? ', parity included' : ' used'}
				</span>
			</div>
			<div class="bar {usageTone(used)}" role="img" aria-label="{formatPercent(used * 100, 0)} full"><span style:width="{used * 100}%"></span></div>

			{#if pool.notes.length}
				<ul class="notes" aria-label="Worth a look">
					{#each pool.notes as n (n.text)}
						<li><span class="badge {n.tone}">{n.tone === 'bad' ? 'Problem' : n.tone === 'warn' ? 'Look at' : 'Note'}</span> <span>{n.text}</span></li>
					{/each}
				</ul>
			{:else}
				<p class="small ok-text">Nothing stands out: healthy, no errors, scrubbed on schedule.</p>
			{/if}

			{#if !open}
				<p class="summary muted small">{summary(pool).join(' · ')} <button type="button" class="link-button" onclick={() => toggle(pool.name)}>Show details</button></p>
			{:else}
			<div id="pool-body-{pool.name}">

			<div class="two">
				<section aria-label="Status of {pool.name}">
					<h3>Status</h3>
					<dl>
						<dt>Last scan</dt>
						<dd>
							{scanText(pool.scan)}
							<!-- TrueNAS reports an absurd time left right after a scan starts (0%): only show one that is believable -->
							{#if pool.scan?.state === 'SCANNING' && pool.scan.secondsLeft && (pool.scan.percentage ?? 0) >= 1 && pool.scan.secondsLeft < 30 * 86400}· about {formatDuration(pool.scan.secondsLeft)} left{/if}
							{#if pool.scan?.endedAt}<span class="muted"> ({formatDateTime(pool.scan.endedAt)}{pool.scan.state === 'FINISHED' && pool.scan.bytesProcessed ? `, ${formatBytes(pool.scan.bytesProcessed)} checked` : ''})</span>{/if}
						</dd>
						<dt>Scrub schedule</dt>
						<dd>
							{scrubScheduleText(pool.scrub)}
							{#if canWrite && (pool.status === 'ONLINE' || pool.status === 'DEGRADED') && scheduleOpen !== pool.name}
								<button type="button" class="link-button" onclick={() => (scheduleOpen = pool.name)}>{pool.scrub ? 'Change…' : 'Schedule scrubs…'}</button>
							{/if}
						</dd>
						{#if pool.upgraded !== null}
							<dt>ZFS features</dt>
							<dd>
								{pool.upgraded ? 'All enabled' : 'Newer features are available'}
								{#if !pool.upgraded && canWrite && (pool.status === 'ONLINE' || pool.status === 'DEGRADED') && upgradeAsk?.pool !== pool.name}
									<button type="button" class="link-button" onclick={() => ((upgradeAsk = { pool: pool.name, confirm: '', oneWay: false }), (upgradeNote = null))}>Upgrade pool…</button>
								{/if}
							</dd>
						{/if}
						{#each facts(pool) as [k, v] (k)}
							<dt>{k}</dt>
							<dd class={k === 'GUID' || k === 'Mountpoint' ? 'mono' : ''}>{v}</dd>
						{/each}
					</dl>
					{#if pool.scan?.state === 'SCANNING' && pool.scan.percentage !== null}
						<div class="bar slim" role="img" aria-label="{pool.scan.percentage.toFixed(0)}% scanned"><span style:width="{pool.scan.percentage}%"></span></div>
					{/if}
					{#if canWrite && (pool.status === 'ONLINE' || pool.status === 'DEGRADED')}
						<div class="scrub">
							{#if pool.scan?.state === 'SCANNING'}
								{#if pool.scan.kind === 'SCRUB'}<button type="button" onclick={() => (scrubAsk = { pool: pool.name, action: 'STOP' })} disabled={scrubBusy}>Stop scrub…</button>{/if}
							{:else}
								<button type="button" onclick={() => (scrubAsk = { pool: pool.name, action: 'START' })} disabled={scrubBusy}>Start scrub…</button>
							{/if}
						</div>
					{/if}
					{#if scrubAsk?.pool === pool.name}
						<div class="panel confirm" role="alertdialog" aria-label="Confirm">
							{#if scrubAsk.action === 'START'}
								<p>Scrub <strong>{pool.name}</strong> now? A scrub reads every block of the pool and checks it against its checksum, repairing what it can from parity. It can take hours{pool.allocated ? ` (${formatBytes(pool.allocated)} to read)` : ''} and slows everything that uses the pool while it runs. You can stop it again here.</p>
							{:else}
								<p>Stop the scrub on <strong>{pool.name}</strong>? What it has checked so far is not kept: the next scrub starts over.</p>
							{/if}
							<div class="row">
								<button type="button" onclick={scrub} disabled={scrubBusy}>{scrubBusy ? 'Working…' : scrubAsk.action === 'START' ? 'Start the scrub' : 'Stop the scrub'}</button>
								<button type="button" onclick={() => (scrubAsk = null)} disabled={scrubBusy}>Cancel</button>
							</div>
						</div>
					{/if}
					{#if upgradeAsk?.pool === pool.name}
						<div class="panel confirm" role="alertdialog" aria-label="Upgrade {pool.name}">
							<p>Enable every new ZFS feature on <strong>{pool.name}</strong>? <strong>This can not be undone.</strong> A pool with the newer features can no longer be imported by an older TrueNAS, so you could not move it back to a server on an earlier release or start an earlier boot environment on it. Data and shares are not touched, and nothing restarts. Read the release notes first if you may ever go back.</p>
							<label class="field"><span>Type <strong>{pool.name}</strong> to confirm</span><input type="text" bind:value={upgradeAsk.confirm} autocomplete="off" spellcheck="false" placeholder={pool.name} aria-label="Type the pool name to confirm" /></label>
							<label class="check"><input type="checkbox" bind:checked={upgradeAsk.oneWay} /> I understand this can not be undone.</label>
							<div class="row">
								<button type="button" onclick={upgrade} disabled={upgradeBusy || upgradeAsk.confirm.trim() !== pool.name || !upgradeAsk.oneWay}>{upgradeBusy ? 'Working…' : 'Upgrade the pool'}</button>
								<button type="button" onclick={() => (upgradeAsk = null)} disabled={upgradeBusy}>Cancel</button>
							</div>
						</div>
					{/if}
					{#if upgradeNote?.pool === pool.name}<p class="small {upgradeNote.ok ? 'muted' : 'err'}" role="status">{upgradeNote.text}</p>{/if}
					{#if scheduleOpen === pool.name}
						<ScrubScheduleEditor
							{pool}
							onclose={() => (scheduleOpen = null)}
							ondone={(text) => {
								scheduleOpen = null;
								scrubNote = { pool: pool.name, ok: true, text };
								void refresh();
							}}
						/>
					{/if}
					{#if scrubNote?.pool === pool.name}<p class="small {scrubNote.ok ? 'muted' : 'err'}" role="status">{scrubNote.text}</p>{/if}
				</section>

				<section aria-label="Where the space of {pool.name} goes">
					<h3>Where the space goes</h3>
					{#if pool.usage.length}
						{@const total = pool.usage.reduce((s, u) => s + (u.bytes ?? 0), 0) || 1}
						<ul class="usage">
							{#each pool.usage as u (u.key)}
								<li>
									<span>{u.label}</span>
									<span class="num">{formatBytes(u.bytes)}</span>
									<div class="bar slim" aria-hidden="true"><span style:width="{((u.bytes ?? 0) / total) * 100}%"></span></div>
								</li>
							{/each}
						</ul>
						<p class="muted small">These count usable space. The pool's own figure above includes the parity disks, so it is larger. Snapshots hold space that datasets deleted since they were taken still occupy; the Snapshots page lists them by dataset.</p>
					{:else}
						<p class="muted small">The root dataset's usage could not be read.</p>
					{/if}
				</section>
			</div>

			<section aria-label="Layout of {pool.name}">
				<h3>Layout</h3>
				{#if canEdit(pool)}
					<p class="edit-actions">
						<button type="button" class="link-button" onclick={() => ((editing = { pool: pool.name, action: 'add-data' }), (editNote = null))}>Add disks…</button>
						<button type="button" class="link-button" onclick={() => ((editing = { pool: pool.name, action: 'autotrim' }), (editNote = null))}>Turn automatic TRIM {pool.autotrim === 'on' ? 'off' : 'on'}…</button>
					</p>
				{/if}
				{#if editing?.pool === pool.name}
					{#key `${editing.action}:${editing.guid ?? ''}`}
						<PoolEdit {pool} action={editing.action} guid={editing.guid} onclose={() => (editing = null)} ondone={(m) => void afterEdit(pool.name, m)} />
					{/key}
				{/if}
				{#if editNote?.pool === pool.name}<p class="small muted" role="status">{editNote.text}</p>{/if}
				{#each VDEV_ROLES as role (role.role)}
					{@const group = pool.groups.find((g) => g.role === role.role)}
					{#if group}
						<h4>{role.label} <span class="muted small">{role.hint}</span></h4>
						<div class="scroll">
							<table class="vdevs">
								<thead>
									<tr><th>Device</th><th>Disk</th><th>Size</th><th>Temp</th><th>State</th><th class="num">Read</th><th class="num">Write</th><th class="num">Checksum</th><th class="num">Read / written</th>{#if canEdit(pool)}<th></th>{/if}</tr>
								</thead>
								<tbody>
									{#each group.vdevs as v (v.guid || v.name)}
										{@render row(v, 0, role.role === 'data', pool, role.role)}
									{/each}
								</tbody>
							</table>
						</div>
					{/if}
				{/each}
				{#if !pool.groups.length}<p class="muted small">TrueNAS gave no layout for this pool.</p>{/if}
				<p class="muted small">Errors are counted since the pool was last imported. Read and written are bytes through that device since then.</p>
			</section>

			<section aria-label="Settings of {pool.name}">
				<details open>
					<summary><h3>Settings of the pool's root dataset <span class="muted small">what new datasets in {pool.name} start with</span></h3></summary>
					{#if pool.settings.length}
						<table class="settings">
							<thead><tr><th>Setting</th><th>Value</th><th>Set</th></tr></thead>
							<tbody>
								{#each pool.settings as s (s.key)}
									<tr>
										<td>{s.label}</td>
										<td class="mono">{s.value}</td>
										<td class="muted">{s.source === 'local' ? 'on this dataset' : s.source === 'inherited' ? 'inherited' : s.source === 'default' ? 'default' : ''}</td>
									</tr>
								{/each}
							</tbody>
						</table>
						<p class="muted small">Change these on the Datasets page (compression, access times, snapshot folder) or in the TrueNAS UI (record size, sync, deduplication and the rest).</p>
					{:else}
						<p class="muted small">The root dataset's settings could not be read.</p>
					{/if}
				</details>
			</section>
			</div>
			{/if}
		</article>
	{:else}
		<p class="panel empty">TrueNAS lists no pools.</p>
	{/each}
{/if}

{#snippet row(v: ZfsVdev, depth: number, top: boolean, pool: ZfsPool, role: VdevRole)}
	<tr class:group={depth === 0 && v.children.length > 0}>
		<td style:padding-left="{0.5 + depth * 1.3}rem">
			<span class="mono">{v.disk?.name ?? v.name}</span>
			{#if depth === 0 && v.children.length}<span class="muted small"> {top ? describeVdev(v) : v.type}</span>{/if}
		</td>
		<td>
			{#if v.disk}{v.disk.model ?? '–'}{#if v.disk.type}<span class="muted small block">{v.disk.type}{v.disk.rpm ? ` · ${v.disk.rpm} rpm` : ''}{v.disk.bus ? ` · ${v.disk.bus}` : ''}</span>{/if}{:else if depth > 0 || !v.children.length}<span class="muted small mono">{v.device ?? ''}</span>{/if}
		</td>
		<td class="num">{formatBytes(v.disk?.size ?? v.size)}{#if v.allocated && v.size}<span class="muted small block">{formatPercent((v.allocated / v.size) * 100, 0)} used</span>{/if}</td>
		<td class="num {tempTone(v.disk?.temperature ?? null)}">{v.disk?.temperature != null ? `${v.disk.temperature} °C` : ''}</td>
		<td><span class="badge {vdevTone(v.status)}">{v.status}</span></td>
		<td class="num" class:bad-text={v.readErrors > 0}>{v.readErrors}</td>
		<td class="num" class:bad-text={v.writeErrors > 0}>{v.writeErrors}</td>
		<td class="num" class:bad-text={v.checksumErrors > 0}>{v.checksumErrors}</td>
		<td class="num muted">{v.bytesRead !== null ? `${formatBytes(v.bytesRead)} / ${formatBytes(v.bytesWritten)}` : ''}</td>
		{#if canEdit(pool)}
			<td class="row-actions">
				{#if role !== 'spare' || depth === 0}
					{#each vdevActions(pool, v) as a (a)}
						<button type="button" class="link-button" onclick={() => ((editing = { pool: pool.name, action: a as EditAction, guid: v.guid }), (editNote = null))}>{ACTION_LABEL[a]}</button>
					{/each}
				{/if}
			</td>
		{/if}
	</tr>
	{#each v.children as c (c.guid || c.name)}
		{@render row(c, depth + 1, top, pool, role)}
	{/each}
{/snippet}

<style>
	.toggle {
		all: unset;
		cursor: pointer;
		display: inline-grid;
		place-items: center;
		width: 1.6rem;
		height: 1.6rem;
		border-radius: 6px;
		color: var(--muted, inherit);
	}
	.toggle:hover {
		background: var(--hover, rgba(128, 128, 128, 0.15));
	}
	.toggle:focus-visible {
		outline: 2px solid var(--accent);
	}
	.toggle svg {
		transition: transform 0.12s;
	}
	.toggle.open svg {
		transform: rotate(90deg);
	}
	.summary {
		margin: 0.5rem 0 0;
	}
	.left a {
		color: var(--text);
	}
	.scrub {
		margin-top: 0.6rem;
	}
	.edit-actions {
		margin: 0 0 0.4rem;
	}
	.edit-actions .link-button:first-child {
		margin-left: 0;
	}
	.row-actions {
		white-space: nowrap;
		text-align: right;
	}
	.link-button {
		all: unset;
		cursor: pointer;
		color: var(--accent);
		font-size: 0.85rem;
		margin-left: 0.5rem;
	}
	.link-button:hover {
		text-decoration: underline;
	}
	.link-button:focus-visible {
		outline: 2px solid var(--accent);
	}
	.confirm {
		margin-top: 0.6rem;
		display: grid;
		gap: 0.6rem;
	}
	.confirm p {
		margin: 0;
	}
	.confirm .row {
		display: flex;
		gap: 0.5rem;
	}
	.err {
		color: var(--bad);
	}
	.page-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 1rem;
		margin-bottom: 1rem;
	}
	.page-head h1 {
		margin: 0;
	}
	.page-head p {
		margin: 0.2rem 0 0;
	}
	.actions {
		display: flex;
		align-items: center;
		gap: 0.6rem;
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
	.pool {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.9rem;
		margin-bottom: 1.2rem;
	}
	.head {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		flex-wrap: wrap;
	}
	.head h2 {
		margin: 0;
		font-size: 1.15rem;
		text-transform: none;
		letter-spacing: 0;
		color: var(--text);
	}
	.spacer {
		flex: 1;
	}
	h3 {
		margin: 0 0 0.5rem;
		font-size: 0.95rem;
		text-transform: none;
		letter-spacing: 0;
		color: var(--text);
	}
	summary {
		cursor: pointer;
	}
	summary h3 {
		display: inline;
	}
	h4 {
		margin: 0.8rem 0 0.3rem;
		font-size: 0.85rem;
	}
	.small {
		font-size: 0.8rem;
	}
	.error {
		color: var(--bad);
	}
	.ok-text {
		color: var(--ok);
		margin: 0;
	}
	.warn-box {
		border-color: color-mix(in srgb, var(--warn) 50%, transparent);
		margin-bottom: 1rem;
	}
	.warn-box ul {
		margin: 0.3rem 0 0;
		padding-left: 1.2rem;
	}
	.notes {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.35rem;
	}
	.notes li {
		display: flex;
		gap: 0.5rem;
		align-items: baseline;
		font-size: 0.88rem;
	}
	.two {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
		gap: 1.2rem;
	}
	dl {
		display: grid;
		grid-template-columns: minmax(9rem, auto) 1fr;
		gap: 0.3rem 1rem;
		margin: 0;
		font-size: 0.88rem;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.usage {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.5rem;
	}
	.usage li {
		display: grid;
		grid-template-columns: 1fr auto;
		gap: 0.15rem 1rem;
		font-size: 0.88rem;
	}
	.usage .bar {
		grid-column: 1 / -1;
	}
	.bar.slim {
		height: 4px;
	}
	.scroll {
		overflow-x: auto;
	}
	table {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.85rem;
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
		padding: 0.3rem 0.5rem;
		border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
		vertical-align: baseline;
	}
	th.num,
	td.num {
		text-align: right;
	}
	tr.group td {
		background: var(--panel-2);
		font-weight: 600;
	}
	.block {
		display: block;
	}
	td.num {
		white-space: nowrap;
	}
	td.warn {
		color: var(--warn);
	}
	td.bad {
		color: var(--bad);
	}
	.bad-text {
		color: var(--bad);
		font-weight: 700;
	}
	.settings td:first-child {
		width: 45%;
	}
</style>
