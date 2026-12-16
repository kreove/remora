<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { formatBytes, formatDateTime, formatRelative } from '#lib/format.ts';
	import { cpuLabel, STATE_LABEL, type VmDeviceKind } from '#lib/vms.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const v = $derived(data.vms);
	let loading = $state(false);
	let open = $state<Record<number, boolean>>({});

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
		<p class="muted small">TrueNAS's own virtual machines (KVM): what runs, what each is given, and what is attached to it. Read-only for now.</p>
	</div>
	<div class="actions">
		{#if v}<span class="muted small" title={formatDateTime(v.readAt)}>Read {formatRelative(v.readAt)}</span>{/if}
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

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
						<tr><th></th><th>Name</th><th>State</th><th>CPU</th><th class="num">Memory</th><th>Boot</th><th>Devices</th></tr>
					</thead>
					<tbody>
						{#each v.vms as vm (vm.id)}
							<tr>
								<td class="chev">
									<button type="button" class="link" aria-expanded={!!open[vm.id]} aria-label={`${open[vm.id] ? 'Hide' : 'Show'} the details of ${vm.name}`} onclick={() => (open[vm.id] = !open[vm.id])}>{open[vm.id] ? '▾' : '▸'}</button>
								</td>
								<td><strong>{vm.name}</strong>{#if vm.description}<div class="muted small">{vm.description}</div>{/if}</td>
								<td><span class="badge {TONE[vm.state]}">{STATE_LABEL[vm.state]}</span></td>
								<td>{cpuLabel(vm)}</td>
								<td class="num">
									{formatBytes(vm.memory)}
									{#if vm.memoryInUse !== null}<div class="muted small">{formatBytes(vm.memoryInUse)} in use</div>{/if}
								</td>
								<td class="small">{vm.uefi ? 'UEFI' : 'legacy BIOS'}{vm.autostart ? ', at boot' : ''}</td>
								<td class="muted small">{vm.devices.length}</td>
							</tr>
							{#if open[vm.id]}
								<tr class="detail">
									<td></td>
									<td colspan="6">
										<dl>
											<dt>CPU mode</dt><dd>{vm.cpuMode}{vm.cpuModel ? ` (${vm.cpuModel})` : ''}</dd>
											<dt>Machine</dt><dd>{vm.machineType ?? 'default'}{vm.secureBoot ? ', secure boot' : ''}{vm.tpm ? ', TPM' : ''}</dd>
											{#if vm.minMemory !== null}<dt>Memory floor</dt><dd>{formatBytes(vm.minMemory)} (ballooning)</dd>{/if}
											<dt>Graceful shutdown</dt><dd>up to {vm.shutdownTimeout} s</dd>
											{#if vm.pid !== null}<dt>Process</dt><dd class="mono">{vm.pid}{vm.domainState ? ` · ${vm.domainState}` : ''}</dd>{/if}
										</dl>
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
	.num {
		text-align: right;
		white-space: nowrap;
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
