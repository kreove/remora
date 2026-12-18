<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { formatBytes, formatDateTime, formatRelative } from '#lib/format.ts';
	import { cpuLabel, STATE_LABEL, type VmDeviceKind } from '#lib/vms.ts';
	import VmConsoleDialog from '#lib/components/VmConsoleDialog.svelte';
	import VmCreateDialog from '#lib/components/VmCreateDialog.svelte';
	import VmCloneDialog from '#lib/components/VmCloneDialog.svelte';
	import VmDeleteDialog from '#lib/components/VmDeleteDialog.svelte';
	import IsoFolderDialog from '#lib/components/IsoFolderDialog.svelte';
	import VmEditDialog from '#lib/components/VmEditDialog.svelte';
	import VmPreview from '#lib/components/VmPreview.svelte';
	import { getLive } from '#lib/live.svelte.ts';
	import { getViewer } from '#lib/viewer.ts';
	import { postJson } from '#lib/write.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const v = $derived(data.vms);
	let loading = $state(false);
	let open = $state<Record<number, boolean>>({});
	const live = getLive();
	const viewer = getViewer();
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);

	// Start, stop, restart, power off: one VM at a time, after a confirmation (the VM's name typed for everything but a start). The server reads the state again.
	type Action = 'vm-start' | 'vm-stop' | 'vm-restart' | 'vm-poweroff' | 'vm-suspend' | 'vm-resume';
	let creating = $state(false);
	let isoSetup = $state(false);
	let consoleOf = $state<{ id: number; name: string } | null>(null);
	let editing = $state<{ id: number; name: string } | null>(null);
	let deleting = $state<{ id: number; name: string } | null>(null);
	let cloning = $state<{ id: number; name: string } | null>(null);
	let ask = $state<{ id: number; name: string; action: Action } | null>(null);
	let typed = $state('');
	let acting = $state(false);
	let note = $state<{ tone: 'ok' | 'bad'; text: string } | null>(null);
	const ASK: Record<Action, { text: (n: string) => string; button: string; warn: string | null }> = {
		'vm-start': { text: (n) => `Start ${n}?`, button: 'Start', warn: null },
		'vm-stop': { text: (n) => `Ask ${n} to shut down?`, button: 'Shut down', warn: 'This sends the guest a shutdown request, like pressing the power button. A guest that ignores it keeps running; use "Power off" then.' },
		'vm-restart': { text: (n) => `Restart ${n}?`, button: 'Restart', warn: 'The guest is restarted and its unsaved work is lost.' },
		'vm-poweroff': { text: (n) => `Power off ${n}?`, button: 'Power off', warn: 'The same as pulling the plug: nothing is saved and the guest may need to repair its disks when it starts again.' },
		'vm-suspend': { text: (n) => `Suspend ${n}?`, button: 'Suspend', warn: 'The guest is paused in memory, keeps its memory reserved and carries on where it was when resumed. Network connections to it may time out meanwhile.' },
		'vm-resume': { text: (n) => `Resume ${n}?`, button: 'Resume', warn: null }
	};
	const DONE: Record<Action, string> = { 'vm-start': 'is starting', 'vm-stop': 'was asked to shut down', 'vm-restart': 'is restarting', 'vm-poweroff': 'was powered off', 'vm-suspend': 'was suspended', 'vm-resume': 'was resumed' };
	// Starting and resuming need no typed name; everything else does.
	const NO_NAME: readonly Action[] = ['vm-start', 'vm-resume'];

	function begin(id: number, name: string, action: Action) {
		ask = { id, name, action };
		typed = '';
		note = null;
	}

	async function act() {
		if (!ask) return;
		acting = true;
		const was = ask;
		const result = await postJson('/api/vms', { action: was.action, id: was.id, ...(NO_NAME.includes(was.action) ? {} : { confirm: typed }) });
		acting = false;
		if (!result.ok) {
			note = { tone: 'bad', text: result.message };
			return;
		}
		ask = null;
		note = { tone: 'ok', text: `${was.name} ${DONE[was.action]}.` };
		await invalidateAll();
	}

	async function refresh(): Promise<void> {
		loading = true;
		try {
			await invalidateAll();
		} finally {
			loading = false;
		}
	}
	// A VM's state changes on its own (a guest shuts itself down): look again every half minute while the page is open.
	$effect(() => {
		const t = setInterval(() => void invalidateAll(), 30_000);
		return () => clearInterval(t);
	});

	const TONE: Record<string, string> = { RUNNING: 'ok', STOPPED: '', SUSPENDED: 'warn', ERROR: 'bad', UNKNOWN: 'warn' };
	const KIND: Record<VmDeviceKind, string> = { DISK: 'Disk', RAW: 'Raw disk', CDROM: 'CD/DVD', NIC: 'Network', DISPLAY: 'Display', PCI: 'PCI passthrough', USB: 'USB', OTHER: 'Other' };
	const running = $derived(v?.vms?.filter((x) => x.state === 'RUNNING') ?? []);
	const used = $derived(running.reduce((n, x) => n + (x.memoryInUse ?? 0), 0));
</script>

<header class="page-head">
	<div>
		<h1>Virtual machines</h1>
		<p class="muted small">TrueNAS's own virtual machines (KVM): what runs, what each is given, and what is attached to it. Admins can make, change, clone and delete a VM (a stopped one), and start, shut down, restart, power off, suspend and resume one.</p>
	</div>
	<div class="actions">
		{#if v}<span class="muted small" title={formatDateTime(v.readAt)}>Read {formatRelative(v.readAt)}</span>{/if}
		{#if canWrite}<button type="button" class="primary" onclick={() => ((creating = true), (note = null))}>New virtual machine…</button>{/if}
		{#if canWrite}<button type="button" onclick={() => ((isoSetup = true), (note = null))}>ISO folder…</button>{/if}
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

{#if note}<p class="panel note {note.tone === 'bad' ? 'bad' : 'ok'}" role={note.tone === 'bad' ? 'alert' : 'status'}>{note.text}</p>{/if}

{#if data.problem}<p class="panel error" role="alert">Could not read the virtual machines: {data.problem}</p>{/if}

{#if v}
	{#each v.problems as p (p)}<p class="panel error" role="alert">{p}</p>{/each}
	{#each v.notes as n (n.text)}<p class="panel note {n.tone}" role={n.tone === 'bad' ? 'alert' : 'status'}>{n.text}</p>{/each}

	<section class="tiles" aria-label="Host">
		<div class="panel tile">
			<span class="muted small">Virtualisation</span>
			<strong>{v.host.supported ? 'available' : 'not available'}</strong>
		</div>
		<div class="panel tile">
			<span class="muted small">Virtual machines</span>
			<strong>{v.vms?.length ?? '–'}</strong>
			<span class="muted small">{running.length} running</span>
		</div>
		<div class="panel tile">
			<span class="muted small">Memory free for VMs</span>
			<strong>{v.host.availableMemory !== null ? formatBytes(v.host.availableMemory) : '–'}</strong>
			{#if running.length}<span class="muted small">{formatBytes(used)} in use by running VMs</span>{/if}
		</div>
		<div class="panel tile">
			<span class="muted small">Most vCPUs per VM</span>
			<strong>{v.host.maxVcpus ?? '–'}</strong>
		</div>
	</section>

	{#if v.vms === null}
		<p class="muted">The virtual machines could not be read.</p>
	{:else if v.vms.length === 0}
		<section class="panel block"><p class="muted">No virtual machine is set up on this server.</p></section>
	{:else}
		<section class="panel block" aria-label="Virtual machines">
			<div class="table-wrap">
				<table>
					<thead>
						<tr><th></th><th>Name</th><th>State</th><th>CPU</th><th class="num">Memory</th><th>Boot</th>{#if canWrite}<th class="act">Actions</th>{/if}</tr>
					</thead>
					<tbody>
						{#each v.vms as vm (vm.id)}
							<tr>
								<td class="chev">
									<button type="button" class="link" aria-expanded={!!open[vm.id]} aria-label={`${open[vm.id] ? 'Hide' : 'Show'} the details of ${vm.name}`} onclick={() => (open[vm.id] = !open[vm.id])}>{open[vm.id] ? '▾' : '▸'}</button>
								</td>
								<td>
									<strong>{vm.name}</strong>{#if vm.description}<div class="muted small">{vm.description}</div>{/if}
								</td>
								<td><span class="badge {TONE[vm.state]}">{STATE_LABEL[vm.state]}</span></td>
								<td>{cpuLabel(vm)}</td>
								<td class="num">
									{formatBytes(vm.memory)}
									{#if vm.memoryInUse !== null}<div class="muted small">{formatBytes(vm.memoryInUse)} in use</div>{/if}
								</td>
								<td class="small">
									{vm.uefi ? 'UEFI' : 'legacy BIOS'}{vm.autostart ? ', at boot' : ''}
									<div class="muted">{vm.devices.length} {vm.devices.length === 1 ? 'device' : 'devices'}</div>
								</td>
								{#if canWrite}
									<td class="act">
										<div class="row-actions">
											<button type="button" class="link" onclick={() => ((editing = { id: vm.id, name: vm.name }), (note = null))}>Edit…</button>
											{#if vm.state === 'STOPPED'}
												<button type="button" class="link" onclick={() => begin(vm.id, vm.name, 'vm-start')}>Start</button>
												<button type="button" class="link" onclick={() => ((cloning = { id: vm.id, name: vm.name }), (note = null))}>Clone…</button>
												<button type="button" class="link" onclick={() => ((deleting = { id: vm.id, name: vm.name }), (note = null))}>Delete…</button>
											{:else if vm.state === 'RUNNING'}
												<button type="button" class="link" onclick={() => (consoleOf = { id: vm.id, name: vm.name })}>Console</button>
												<button type="button" class="link" onclick={() => begin(vm.id, vm.name, 'vm-stop')}>Shut down</button>
												<button type="button" class="link" onclick={() => begin(vm.id, vm.name, 'vm-restart')}>Restart</button>
												<button type="button" class="link" onclick={() => begin(vm.id, vm.name, 'vm-suspend')}>Suspend</button>
												<button type="button" class="link" onclick={() => begin(vm.id, vm.name, 'vm-poweroff')}>Power off</button>
											{:else if vm.state === 'SUSPENDED'}
												<button type="button" class="link" onclick={() => begin(vm.id, vm.name, 'vm-resume')}>Resume</button>
											{/if}
										</div>
									</td>
								{/if}
							</tr>
							{#if canWrite && ask && ask.id === vm.id}
								<tr class="detail">
									<td></td>
									<td colspan={6}>
										<form class="ask" onsubmit={(e) => (e.preventDefault(), void act())}>
											<span class="small">{ASK[ask.action].text(vm.name)}</span>
											{#if ASK[ask.action].warn}<span class="small muted">{ASK[ask.action].warn}</span>{/if}
											{#if !NO_NAME.includes(ask.action)}
												<label class="small">Type <span class="mono">{vm.name}</span> to confirm <input type="text" bind:value={typed} autocomplete="off" spellcheck="false" /></label>
											{/if}
											<span class="ask-buttons">
												<button type="submit" class="primary" disabled={acting || (!NO_NAME.includes(ask.action) && typed !== vm.name)}>{acting ? 'Working…' : ASK[ask.action].button}</button>
												<button type="button" onclick={() => (ask = null)} disabled={acting}>Cancel</button>
											</span>
										</form>
									</td>
								</tr>
							{/if}
							{#if open[vm.id]}
								<tr class="detail">
									<td></td>
									<td colspan={canWrite ? 6 : 5}>
										<div class="top">
										<dl>
											<dt>CPU mode</dt><dd>{vm.cpuMode}{vm.cpuModel ? ` (${vm.cpuModel})` : ''}</dd>
											<dt>Machine</dt><dd>{vm.machineType ?? 'default'}{vm.secureBoot ? ', secure boot' : ''}{vm.tpm ? ', TPM' : ''}</dd>
											{#if vm.minMemory !== null}<dt>Memory floor</dt><dd>{formatBytes(vm.minMemory)} (ballooning)</dd>{/if}
											<dt>Graceful shutdown</dt><dd>up to {vm.shutdownTimeout} s</dd>
											{#if vm.pid !== null}<dt>Process</dt><dd class="mono">{vm.pid}{vm.domainState ? ` · ${vm.domainState}` : ''}</dd>{/if}
										</dl>
										{#if canWrite && vm.state === 'RUNNING'}
											<VmPreview vm={{ id: vm.id, name: vm.name }} onopen={() => (consoleOf = { id: vm.id, name: vm.name })} />
										{/if}
										</div>
										{#if vm.devices.length}
											<table class="inner">
												<thead><tr><th>Boot order</th><th>Kind</th><th>Attached</th><th>Type</th></tr></thead>
												<tbody>
													{#each vm.devices as d (d.id)}
														<tr>
															<td class="num">{d.order}{d.bootable ? ' · boot' : ''}</td>
															<td>{KIND[d.kind]}</td>
															<td class="mono small">{d.summary}</td>
															<td class="muted small">{d.bus ?? '–'}</td>
														</tr>
													{/each}
												</tbody>
											</table>
										{:else}
											<p class="muted small">No device is attached.</p>
										{/if}
									</td>
								</tr>
							{/if}
						{/each}
					</tbody>
				</table>
			</div>
		</section>
	{/if}
{/if}

{#if consoleOf}
	<VmConsoleDialog vm={consoleOf} onclose={() => (consoleOf = null)} />
{/if}

{#if editing}
	{#key editing.id}
		<VmEditDialog
			vm={editing}
			onclose={() => (editing = null)}
			ondone={async (text) => {
				editing = null;
				note = { tone: 'ok', text };
				await invalidateAll();
			}}
		/>
	{/key}
{/if}

{#if cloning}
	{#key cloning.id}
		<VmCloneDialog
			vm={cloning}
			taken={v?.vms?.map((x) => x.name) ?? []}
			onclose={() => (cloning = null)}
			ondone={async (text) => {
				cloning = null;
				note = { tone: 'ok', text };
				await invalidateAll();
			}}
		/>
	{/key}
{/if}

{#if deleting}
	{#key deleting.id}
		<VmDeleteDialog
			vm={deleting}
			onclose={() => (deleting = null)}
			ondone={async (text) => {
				deleting = null;
				note = { tone: 'ok', text };
				await invalidateAll();
			}}
		/>
	{/key}
{/if}

{#if isoSetup}
	<IsoFolderDialog
		onclose={() => (isoSetup = false)}
		ondone={(folder) => {
			isoSetup = false;
			note = { tone: 'ok', text: folder ? `The ISO folder is ${folder}. A CD-ROM can now be picked from the images in it.` : 'No ISO folder is used now.' };
		}}
	/>
{/if}

{#if creating}
	<VmCreateDialog
		onclose={() => (creating = false)}
		ondone={async (made) => {
			creating = false;
			note = { tone: 'ok', text: `${made} was made. It is not started yet.` };
			await invalidateAll();
		}}
	/>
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
		align-items: center;
		gap: 0.6rem;
		flex-wrap: wrap;
		justify-content: flex-end;
	}
	.small {
		font-size: 0.8rem;
	}
	.note.warn {
		border-left: 3px solid var(--warn, #b80);
	}
	.note.bad {
		border-left: 3px solid var(--bad, #c00);
	}
	.tiles {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
		gap: 0.6rem;
		margin-bottom: 0.8rem;
	}
	.tile {
		display: grid;
		gap: 0.15rem;
	}
	.tile strong {
		font-size: 1.3rem;
	}
	.table-wrap {
		overflow-x: auto;
	}
	table {
		width: 100%;
		border-collapse: collapse;
	}
	th,
	td {
		text-align: left;
		vertical-align: middle;
		padding: 0.55rem 0.7rem;
		border-bottom: 1px solid var(--border, #ffffff14);
	}
	th {
		font-size: 0.75rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.03em;
		color: var(--muted);
		white-space: nowrap;
	}
	th.num,
	td.num {
		text-align: right;
	}
	th.act,
	td.act {
		text-align: right;
	}
	td:nth-child(4),
	td:nth-child(6) {
		white-space: nowrap;
	}
	tbody tr:last-child td {
		border-bottom: 0;
	}
	.num {
		text-align: right;
		white-space: nowrap;
	}
	.row-actions {
		display: flex;
		gap: 0.2rem 0.8rem;
		justify-content: flex-end;
		flex-wrap: wrap;
		max-width: 15rem;
		margin-left: auto;
	}
	.row-actions .link {
		color: var(--accent);
		padding: 0;
		text-decoration: none;
	}
	.row-actions .link:hover {
		text-decoration: underline;
	}
	.ask {
		display: grid;
		gap: 0.4rem;
		max-width: 36rem;
	}
	.ask label {
		display: grid;
		gap: 0.25rem;
	}
	.ask-buttons {
		display: flex;
		gap: 0.5rem;
	}
	.page-head .primary,
	.ask .primary {
		background: var(--accent);
		border-color: var(--accent);
		color: #fff;
	}
	.note.ok {
		border-left: 3px solid var(--ok, #2a7);
	}
	.chev {
		width: 1.6rem;
	}
	.link {
		background: none;
		border: 0;
		cursor: pointer;
		padding: 0.1rem 0.3rem;
		color: inherit;
	}
	.detail td {
		background: var(--surface-2, transparent);
	}
	.top {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem 2rem;
		align-items: flex-start;
	}
	dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.25rem 1.2rem;
		margin: 0.4rem 0 0.6rem;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
	}
	.inner {
		width: 100%;
	}
</style>
