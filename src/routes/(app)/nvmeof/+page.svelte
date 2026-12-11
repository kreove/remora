<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import HostForm from '#lib/components/nvmeof/HostForm.svelte';
	import LinkForm from '#lib/components/nvmeof/LinkForm.svelte';
	import NamespaceForm from '#lib/components/nvmeof/NamespaceForm.svelte';
	import PortForm from '#lib/components/nvmeof/PortForm.svelte';
	import SubsysForm from '#lib/components/nvmeof/SubsysForm.svelte';
	import { formatBytes, formatDateTime, formatRelative } from '#lib/format.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import type { NvmeChoices, NvmeNamespace, NvmeSubsystem } from '#lib/nvmeof.ts';
	import { getViewer } from '#lib/viewer.ts';
	import { postJson } from '#lib/write.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let loading = $state(false);
	const nvme = $derived(data.nvme);

	const live = getLive();
	const viewer = getViewer();
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);

	async function refresh(): Promise<void> {
		loading = true;
		try {
			await invalidateAll();
		} finally {
			loading = false;
		}
	}

	let note = $state<{ ok: boolean; text: string } | null>(null);
	let busy = $state(false);

	// --- the form that is open, if any (one at a time) ---
	type Edit =
		| { kind: 'subsys'; subsystem: NvmeSubsystem | null }
		| { kind: 'namespace'; subsystem: NvmeSubsystem }
		| { kind: 'allow'; subsystem: NvmeSubsystem }
		| { kind: 'offer'; subsystem: NvmeSubsystem }
		| { kind: 'port' }
		| { kind: 'host' };
	let edit = $state<Edit | null>(null);
	let choices = $state<NvmeChoices | null>(null);

	async function loadChoices(): Promise<void> {
		choices = null;
		try {
			const res = await fetch('/api/nvmeof/choices');
			if (res.ok) choices = (await res.json()) as NvmeChoices;
			else note = { ok: false, text: (await res.json().catch(() => null))?.message ?? `Could not read the choices (HTTP ${res.status}).` };
		} catch (err) {
			note = { ok: false, text: `Could not read the choices: ${(err as Error).message}` };
		}
	}
	function open(e: Edit): void {
		pending = null;
		serviceAsk = null;
		note = null;
		edit = e;
		if (e.kind === 'namespace' || e.kind === 'port') void loadChoices();
	}
	async function done(message: string): Promise<void> {
		edit = null;
		note = { ok: true, text: message };
		await refresh();
	}

	// --- a delete, a removal or a switch-off: a confirmation first (a name typed where a host could lose a disk) ---
	interface Pending {
		title: string;
		body: string;
		/** The name to type, or null when a button is enough. */
		type: string | null;
		button: string;
		send: () => Promise<{ ok: true } | { ok: false; message: string }>;
		/** Offered when the thing is in use by a connected host. */
		accept?: { text: string } | undefined;
	}
	let pending = $state<Pending | null>(null);
	let typed = $state('');
	let acceptDisc = $state(false);

	function ask(p: Pending): void {
		edit = null;
		serviceAsk = null;
		note = null;
		typed = '';
		acceptDisc = false;
		pending = p;
	}
	async function confirmPending(): Promise<void> {
		if (!pending) return;
		busy = true;
		const r = await pending.send();
		busy = false;
		if (r.ok) {
			const t = pending.title;
			pending = null;
			note = { ok: true, text: `${t}: done.` };
			await refresh();
		} else {
			note = { ok: false, text: r.message };
			pending = null;
		}
	}
	const send = (body: Record<string, unknown>) => async () => {
		const r = await postJson('/api/nvmeof', body);
		return r.ok ? ({ ok: true } as const) : ({ ok: false, message: r.message } as const);
	};
	const hostsOn = (n: number) => `${n} connected host${n === 1 ? '' : 's'}`;

	function deleteSubsystem(s: NvmeSubsystem): void {
		ask({
			title: `Delete subsystem ${s.name}`,
			body: s.sessions
				? `${s.name} has ${hostsOn(s.sessions)}: Remora will refuse until they are disconnected.`
				: s.namespaces.length || s.ports.length
					? `${s.name} still holds ${s.namespaces.length} namespace${s.namespaces.length === 1 ? '' : 's'} and is offered on ${s.ports.length} port${s.ports.length === 1 ? '' : 's'}: remove those first.`
					: `Delete the subsystem ${s.nqn}? Hosts can no longer connect to it. No data is touched.`,
			type: s.name,
			button: 'Delete subsystem',
			send: async () => send({ action: 'subsys-delete', id: s.id, confirm: typed.trim() })()
		});
	}
	function removeNamespace(s: NvmeSubsystem, n: NvmeNamespace): void {
		ask({
			title: `Remove namespace ${n.nsid ?? n.id} from ${s.name}`,
			body: `${n.path} stops being offered by ${s.name}. The ${n.type === 'ZVOL' ? 'zvol' : 'file'} and its data are kept.${s.sessions ? ` ${hostsOn(s.sessions)} ${s.sessions === 1 ? 'is' : 'are'} using this subsystem: a disk they have open goes away.` : ''}`,
			type: s.name,
			button: 'Remove namespace',
			accept: s.sessions ? { text: `I accept that ${hostsOn(s.sessions)} lose${s.sessions === 1 ? 's' : ''} this disk.` } : undefined,
			send: async () => send({ action: 'ns-delete', id: n.id, confirm: typed.trim(), acceptDisconnect: acceptDisc })()
		});
	}
	function switchNamespace(s: NvmeSubsystem, n: NvmeNamespace): void {
		if (n.enabled)
			ask({
				title: `Switch namespace ${n.nsid ?? n.id} of ${s.name} off`,
				body: `${n.path} stops being offered until it is switched on again.${s.sessions ? ` ${hostsOn(s.sessions)} ${s.sessions === 1 ? 'is' : 'are'} connected to ${s.name}.` : ''}`,
				type: null,
				button: 'Switch off',
				accept: s.sessions ? { text: 'I accept that connected hosts lose this disk.' } : undefined,
				send: async () => send({ action: 'ns-update', id: n.id, enabled: false, acceptDisconnect: acceptDisc })()
			});
		else void direct({ action: 'ns-update', id: n.id, enabled: true, acceptDisconnect: false }, 'Namespace switched on.');
	}
	async function direct(body: Record<string, unknown>, okText: string): Promise<void> {
		busy = true;
		note = null;
		const r = await postJson('/api/nvmeof', body);
		busy = false;
		note = r.ok ? { ok: true, text: okText } : { ok: false, text: r.message };
		await refresh();
	}
	function withdraw(s: NvmeSubsystem, l: NvmeSubsystem['ports'][number]): void {
		const p = nvme?.ports.find((x) => x.id === l.port);
		ask({
			title: `Take ${s.name} off port ${l.port}`,
			body: `${s.name} is no longer reachable on ${p ? `${p.address}${p.service ? `:${p.service}` : ''}` : `port ${l.port}`}.`,
			type: null,
			button: 'Take off port',
			accept: nvme?.sessions.some((c) => c.subsystem === s.id && c.port === l.port) ? { text: 'I accept that hosts connected through this port are cut off.' } : undefined,
			send: async () => send({ action: 'port-withdraw', link: l.link, acceptDisconnect: acceptDisc })()
		});
	}
	function disallow(s: NvmeSubsystem, h: NvmeSubsystem['hosts'][number]): void {
		ask({
			title: `Take host off ${s.name}`,
			body: `${h.nqn} can no longer connect to ${s.name}${s.allowAnyHost ? ' (it is open to any host, so it can still connect)' : ''}.`,
			type: null,
			button: 'Take off list',
			accept: !s.allowAnyHost && nvme?.sessions.some((c) => c.subsystem === s.id && c.hostnqn === h.nqn) ? { text: 'I accept that this host is cut off now.' } : undefined,
			send: async () => send({ action: 'host-disallow', link: h.link, acceptDisconnect: acceptDisc })()
		});
	}
	function togglePort(id: number, enabled: boolean): void {
		const p = nvme?.ports.find((x) => x.id === id);
		if (!p) return;
		if (!enabled) {
			const n = nvme?.sessions.filter((c) => c.port === id).length ?? 0;
			ask({
				title: `Switch port ${id} off`,
				body: `${p.address}${p.service ? `:${p.service}` : ''} stops accepting connections. TrueNAS may refuse while the service runs.${n ? ` ${hostsOn(n)} ${n === 1 ? 'is' : 'are'} connected through it.` : ''}`,
				type: null,
				button: 'Switch off',
				accept: n ? { text: 'I accept that those hosts are cut off.' } : undefined,
				send: async () => send({ action: 'port-update', id, enabled: false, acceptDisconnect: acceptDisc })()
			});
		} else void direct({ action: 'port-update', id, enabled: true, acceptDisconnect: false }, `Port ${id} switched on.`);
	}
	function deletePort(id: number): void {
		const p = nvme?.ports.find((x) => x.id === id);
		ask({ title: `Delete port ${id}`, body: p?.subsystems.length ? `Port ${id} still offers ${p.subsystems.length} subsystem${p.subsystems.length === 1 ? '' : 's'}: Remora will refuse until they are taken off it.` : `Delete port ${id} (${p?.address})? Nothing is offered on it.`, type: null, button: 'Delete', send: send({ action: 'port-delete', id }) });
	}
	function deleteHost(id: number, nqn: string, used: number): void {
		ask({ title: 'Delete host', body: used ? `${nqn} is allowed on ${used} subsystem${used === 1 ? '' : 's'}: Remora will refuse until it is taken off them.` : `Delete the host ${nqn}? Nothing allows it.`, type: null, button: 'Delete', send: send({ action: 'host-delete', id }) });
	}

	// --- the service: the same controls as the System page, here beside what they affect ---
	let serviceAsk = $state<'start' | 'stop' | 'restart' | null>(null);
	let serviceTyped = $state('');
	const running = $derived(nvme?.service?.state === 'RUNNING');

	function askService(action: 'start' | 'stop' | 'restart'): void {
		edit = null;
		pending = null;
		note = null;
		serviceTyped = '';
		serviceAsk = action;
	}
	async function sendService(): Promise<void> {
		if (!serviceAsk) return;
		busy = true;
		const action = serviceAsk;
		const r = await postJson('/api/system/service', { service: 'nvmet', action, confirm: serviceTyped.trim() });
		busy = false;
		serviceAsk = null;
		note = r.ok ? { ok: true, text: `NVMe-oF ${action === 'start' ? 'started' : action === 'stop' ? 'stopped' : 'restarted'}.` } : { ok: false, text: r.message };
		await refresh();
	}
	async function setBoot(enable: boolean): Promise<void> {
		busy = true;
		note = null;
		const r = await postJson('/api/system/service-boot', { service: 'nvmet', enable });
		busy = false;
		note = r.ok ? { ok: true, text: enable ? 'NVMe-oF will start at boot.' : 'NVMe-oF will no longer start at boot.' } : { ok: false, text: r.message };
		await refresh();
	}

	const portOf = (id: number) => nvme?.ports.find((p) => p.id === id);
	const portText = (id: number) => {
		const p = portOf(id);
		return p ? `${p.address}${p.service ? `:${p.service}` : ''}` : `port ${id}`;
	};
	const subsysNames = (ids: number[]) => ids.map((id) => nvme?.subsystems.find((s) => s.id === id)?.name ?? `subsystem ${id}`).join(', ');
</script>

<header class="page-head">
	<div>
		<h1>NVMe-oF</h1>
		<p class="muted small">Flash storage over the network (NVMe over TCP): the subsystems hosts connect to, the namespaces (zvols or files) behind them, the ports they are offered on, which hosts may connect, and who is connected now. Read from the server; admins can change it. A change that would cut a connected host off is refused unless it is accepted.</p>
	</div>
	<div class="actions">
		{#if nvme}<span class="muted small" title={formatDateTime(nvme.readAt)}>Read {formatRelative(nvme.readAt)}</span>{/if}
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

{#if data.problem}
	<p class="panel error" role="alert">Could not read NVMe-oF: {data.problem}</p>
{/if}

{#if nvme}
	{#each nvme.problems as p (p)}<p class="panel error" role="alert">{p}</p>{/each}

	{#if nvme.notes.length}
		<ul class="panel notes" aria-label="Worth a look">
			{#each nvme.notes as n (n.text)}<li class={n.tone}>{n.text}</li>{/each}
		</ul>
	{/if}

	{#if note}<p class="panel {note.ok ? 'okmsg' : 'error'}" role="status">{note.text}</p>{/if}

	<section class="panel block" aria-label="Service">
		<h2>Service</h2>
		{#if nvme.service}
			<div class="row">
				<span class="badge {running ? 'ok' : 'bad'}">{running ? 'Running' : nvme.service.state === 'STOPPED' ? 'Stopped' : nvme.service.state}</span>
				<span class="muted small">Starts at boot: {nvme.service.enabled ? 'yes' : 'no'}</span>
				{#if nvme.basenqn}<span class="muted small">Base NQN <span class="mono">{nvme.basenqn}</span></span>{/if}
				{#if canWrite}
					<span class="spacer"></span>
					{#if running}
						<button type="button" onclick={() => askService('restart')} disabled={busy}>Restart…</button>
						<button type="button" onclick={() => askService('stop')} disabled={busy}>Stop…</button>
					{:else}
						<button type="button" onclick={() => askService('start')} disabled={busy}>Start…</button>
					{/if}
					<button type="button" onclick={() => void setBoot(!nvme.service!.enabled)} disabled={busy}>{nvme.service.enabled ? 'Do not start at boot' : 'Start at boot'}</button>
				{/if}
			</div>
			{#if serviceAsk}
				<div class="confirm" role="alertdialog" aria-label="Confirm">
					{#if serviceAsk === 'start'}
						<p>Start the NVMe-oF service? Subsystems become reachable on their ports.</p>
					{:else}
						<p>
							{serviceAsk === 'stop' ? 'Stop' : 'Restart'} the NVMe-oF service? <strong>Every host connected to a subsystem is disconnected</strong>{serviceAsk === 'restart' ? ' and can reconnect in a moment' : ' until it is started again'}. A disk on a subsystem goes offline, and the machines that use it may pause or fail.
							{#if nvme.sessions.length}{nvme.sessions.length} controller{nvme.sessions.length === 1 ? ' is' : 's are'} connected now.{/if}
						</p>
						<label>Type <code>nvmet</code> to confirm <input class="mono" bind:value={serviceTyped} autocomplete="off" spellcheck="false" aria-label="Service name" /></label>
					{/if}
					<div class="row">
						<button type="button" onclick={sendService} disabled={busy || (serviceAsk !== 'start' && serviceTyped.trim() !== 'nvmet')}>{busy ? 'Working…' : serviceAsk === 'start' ? 'Start' : serviceAsk === 'stop' ? 'Stop' : 'Restart'}</button>
						<button type="button" onclick={() => (serviceAsk = null)} disabled={busy}>Cancel</button>
					</div>
				</div>
			{/if}
		{:else}
			<p class="muted">TrueNAS lists no NVMe-oF service.</p>
		{/if}
	</section>

	{#if pending}
		<div class="panel confirm" role="alertdialog" aria-label={pending.title}>
			<h3>{pending.title}</h3>
			<p>{pending.body}</p>
			{#if pending.accept}<label class="check"><input type="checkbox" bind:checked={acceptDisc} /> <span>{pending.accept.text}</span></label>{/if}
			{#if pending.type}<label>Type <code>{pending.type}</code> to confirm <input class="mono" bind:value={typed} autocomplete="off" spellcheck="false" aria-label="Name to confirm" /></label>{/if}
			<div class="row">
				<button type="button" onclick={confirmPending} disabled={busy || (pending.type !== null && typed.trim() !== pending.type)}>{busy ? 'Working…' : pending.button}</button>
				<button type="button" onclick={() => (pending = null)} disabled={busy}>Cancel</button>
			</div>
		</div>
	{/if}

	{#if edit}
		<section class="panel block" aria-label="Edit">
			{#if edit.kind === 'subsys'}<SubsysForm {nvme} subsystem={edit.subsystem} onclose={() => (edit = null)} ondone={done} />
			{:else if edit.kind === 'namespace'}<NamespaceForm {nvme} {choices} subsystem={edit.subsystem} onclose={() => (edit = null)} ondone={done} />
			{:else if edit.kind === 'allow'}<LinkForm {nvme} subsystem={edit.subsystem} mode="allow" onclose={() => (edit = null)} ondone={done} />
			{:else if edit.kind === 'offer'}<LinkForm {nvme} subsystem={edit.subsystem} mode="offer" onclose={() => (edit = null)} ondone={done} />
			{:else if edit.kind === 'port'}<PortForm {nvme} {choices} onclose={() => (edit = null)} ondone={done} />
			{:else if edit.kind === 'host'}<HostForm {nvme} onclose={() => (edit = null)} ondone={done} />
			{/if}
		</section>
	{/if}

	<section class="panel block" aria-label="Subsystems">
		<div class="head"><h2>Subsystems</h2>{#if canWrite}<button type="button" onclick={() => open({ kind: 'subsys', subsystem: null })} disabled={busy}>New subsystem…</button>{/if}</div>
		{#if nvme.subsystems.length}
			<div class="scroll">
				<table>
					<thead><tr><th>Subsystem</th><th>Namespaces</th><th>Offered on</th><th>May connect</th><th class="num">Hosts</th>{#if canWrite}<th></th>{/if}</tr></thead>
					<tbody>
						{#each nvme.subsystems as s (s.id)}
							<tr>
								<td>
									<strong>{s.name}</strong>{#if s.allowAnyHost} <span class="badge warn">open</span>{/if}
									<div class="mono muted small">{s.nqn}</div>
								</td>
								<td class="small">
									{#each s.namespaces as n (n.id)}
										<div>
											<span class="mono">{n.nsid ?? n.id}</span> <span class="mono">{n.path}</span>{#if n.size !== null} <span class="muted">{formatBytes(n.size)}</span>{/if}
											{#if !n.enabled}<span class="badge warn">off</span>{/if}{#if n.locked}<span class="badge bad">locked</span>{/if}
											{#if canWrite}
												<button type="button" class="link-button" onclick={() => switchNamespace(s, n)} disabled={busy}>{n.enabled ? 'switch off' : 'switch on'}</button>
												<button type="button" class="link-button" onclick={() => removeNamespace(s, n)} disabled={busy}>remove</button>
											{/if}
										</div>
									{:else}<span class="muted">none</span>{/each}
								</td>
								<td class="small">
									{#each s.ports as l (l.link)}
										<div><span class="mono">{portText(l.port)}</span>{#if portOf(l.port) && !portOf(l.port)?.enabled} <span class="badge warn">off</span>{/if}{#if canWrite} <button type="button" class="link-button" onclick={() => withdraw(s, l)} disabled={busy}>take off</button>{/if}</div>
									{:else}<span class="bad">none</span>{/each}
								</td>
								<td class="small">
									{#if s.allowAnyHost}<span class="muted">any host</span>
									{:else}
										{#each s.hosts as h (h.link)}
											<div class="mono">{h.nqn}{#if canWrite} <button type="button" class="link-button" onclick={() => disallow(s, h)} disabled={busy}>remove</button>{/if}</div>
										{:else}<span class="muted">nobody yet</span>{/each}
									{/if}
								</td>
								<td class="num">{s.sessions || '–'}</td>
								{#if canWrite}
									<td class="acts">
										<button type="button" onclick={() => open({ kind: 'namespace', subsystem: s })} disabled={busy}>Add namespace…</button>
										<button type="button" onclick={() => open({ kind: 'offer', subsystem: s })} disabled={busy}>Offer on port…</button>
										<button type="button" onclick={() => open({ kind: 'allow', subsystem: s })} disabled={busy}>Allow host…</button>
										<button type="button" onclick={() => open({ kind: 'subsys', subsystem: s })} disabled={busy}>Edit…</button>
										<button type="button" onclick={() => deleteSubsystem(s)} disabled={busy}>Delete…</button>
									</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else}
			<p class="muted">No subsystems yet. Make a port and a host below if you want, then create the subsystem, add a namespace to it, offer it on the port and allow the host.</p>
		{/if}
	</section>

	<section class="panel block" aria-label="Ports">
		<div class="head"><h2>Ports</h2>{#if canWrite}<button type="button" onclick={() => open({ kind: 'port' })} disabled={busy}>New port…</button>{/if}</div>
		{#if nvme.ports.length}
			<div class="scroll">
				<table>
					<thead><tr><th>Port</th><th>Address</th><th>State</th><th>Offers</th>{#if canWrite}<th></th>{/if}</tr></thead>
					<tbody>
						{#each nvme.ports as p (p.id)}
							<tr>
								<td>{p.id} <span class="muted small">{p.transport}</span></td>
								<td class="mono small">{p.address}{#if p.service}:{p.service}{/if} <span class="muted">{p.family}</span></td>
								<td><span class="badge {p.enabled ? 'ok' : 'warn'}">{p.enabled ? 'on' : 'off'}</span></td>
								<td class="small">{#if p.subsystems.length}{subsysNames(p.subsystems)}{:else}<span class="muted">nothing</span>{/if}</td>
								{#if canWrite}
									<td class="acts">
										<button type="button" onclick={() => togglePort(p.id, !p.enabled)} disabled={busy}>{p.enabled ? 'Switch off…' : 'Switch on'}</button>
										<button type="button" onclick={() => deletePort(p.id)} disabled={busy}>Delete…</button>
									</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else}
			<p class="muted">No ports yet. A port is the address and TCP port hosts connect to.</p>
		{/if}
	</section>

	<section class="panel block" aria-label="Hosts">
		<div class="head"><h2>Hosts</h2>{#if canWrite}<button type="button" onclick={() => open({ kind: 'host' })} disabled={busy}>New host…</button>{/if}</div>
		<p class="muted small">A host is a machine that connects, named by its NQN. Remora never reads or sets a DH-HMAC-CHAP key: that stays in TrueNAS.</p>
		{#if nvme.hosts.length}
			<div class="scroll">
				<table>
					<thead><tr><th>Host NQN</th><th>Allowed on</th>{#if canWrite}<th></th>{/if}</tr></thead>
					<tbody>
						{#each nvme.hosts as h (h.id)}
							<tr>
								<td class="mono small">{h.nqn}</td>
								<td class="small">{#if h.subsystems.length}{subsysNames(h.subsystems)}{:else}<span class="muted">no subsystem</span>{/if}</td>
								{#if canWrite}<td class="acts"><button type="button" onclick={() => deleteHost(h.id, h.nqn, h.subsystems.length)} disabled={busy}>Delete…</button></td>{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else}
			<p class="muted">No hosts listed. Hosts are only needed for subsystems that are not open to any host.</p>
		{/if}
	</section>

	<section class="panel block" aria-label="Sessions">
		<h2>Connected now</h2>
		{#if nvme.sessions.length}
			<div class="scroll">
				<table>
					<thead><tr><th>Host</th><th>Address</th><th>Subsystem</th><th>Port</th></tr></thead>
					<tbody>
						{#each nvme.sessions as c, i (i)}
							<tr><td class="mono small">{c.hostnqn || '–'}</td><td class="mono small">{c.address || '–'}</td><td class="small">{c.subsystemName || '–'}</td><td class="small">{c.port !== null ? portText(c.port) : '–'}</td></tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else}
			<p class="muted">{running ? 'No host is connected to a subsystem right now.' : 'The service is not running, so nobody can be connected.'}</p>
		{/if}
	</section>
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
	.actions,
	.row {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		flex-wrap: wrap;
	}
	.actions {
		justify-content: flex-end;
	}
	.spacer {
		flex: 1;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}
	.small {
		font-size: 0.8rem;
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
	.link-button {
		padding: 0;
		border: 0;
		background: none;
		color: var(--accent, var(--text));
		text-decoration: underline;
		font-size: 0.8rem;
	}
	.error {
		color: var(--bad);
	}
	.okmsg {
		color: var(--ok, var(--text));
	}
	.bad {
		color: var(--bad);
	}
	.notes {
		list-style: none;
		margin: 0 0 1rem;
		padding: 0.7rem 1rem;
		display: grid;
		gap: 0.3rem;
	}
	.notes .bad {
		color: var(--bad);
	}
	.notes .warn {
		color: var(--warn);
	}
	.block {
		margin-bottom: 1.1rem;
		display: grid;
		gap: 0.7rem;
	}
	.block h2,
	.block p {
		margin: 0;
	}
	.scroll {
		overflow-x: auto;
	}
	table {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.88rem;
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
	th.num,
	td.num {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	td {
		padding: 0.4rem 0.5rem;
		border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
		vertical-align: top;
	}
	.acts {
		white-space: nowrap;
		text-align: right;
	}
	.acts button {
		padding: 0.2rem 0.6rem;
		font-size: 0.8rem;
	}
	.confirm {
		display: grid;
		gap: 0.6rem;
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 0.8rem 1rem;
		margin-bottom: 1.1rem;
	}
	.confirm h3,
	.confirm p {
		margin: 0;
	}
	.confirm label {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}
</style>
