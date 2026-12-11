<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import AuthForm from '#lib/components/iscsi/AuthForm.svelte';
	import ExtentForm from '#lib/components/iscsi/ExtentForm.svelte';
	import InitiatorForm from '#lib/components/iscsi/InitiatorForm.svelte';
	import LunForm from '#lib/components/iscsi/LunForm.svelte';
	import PortalForm from '#lib/components/iscsi/PortalForm.svelte';
	import TargetForm from '#lib/components/iscsi/TargetForm.svelte';
	import { formatBytes, formatDateTime, formatRelative } from '#lib/format.ts';
	import { authLabel, type IscsiAuth, type IscsiChoices, type IscsiExtent, type IscsiInitiatorGroup, type IscsiPortal, type IscsiTarget } from '#lib/iscsi.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import { getViewer } from '#lib/viewer.ts';
	import { postJson } from '#lib/write.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let loading = $state(false);
	const iscsi = $derived(data.iscsi);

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
		| { kind: 'target'; target: IscsiTarget | null }
		| { kind: 'extent'; extent: IscsiExtent | null }
		| { kind: 'lun'; target: IscsiTarget }
		| { kind: 'portal'; portal: IscsiPortal | null }
		| { kind: 'initiator'; group: IscsiInitiatorGroup | null }
		| { kind: 'auth'; cred: IscsiAuth | null };
	let edit = $state<Edit | null>(null);
	let choices = $state<IscsiChoices | null>(null);

	async function loadChoices(): Promise<void> {
		choices = null;
		try {
			const res = await fetch('/api/iscsi/choices');
			if (res.ok) choices = (await res.json()) as IscsiChoices;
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
		if (e.kind === 'extent' || e.kind === 'portal') void loadChoices();
	}
	async function done(message: string): Promise<void> {
		edit = null;
		note = { ok: true, text: message };
		await refresh();
	}

	// --- a delete, a LUN removal or a service change: a confirmation first (a name typed where a client could lose a disk) ---
	interface Pending {
		title: string;
		body: string;
		/** The name to type, or null when a button is enough. */
		type: string | null;
		button: string;
		send: () => Promise<{ ok: true } | { ok: false; message: string }>;
		/** Offered when the thing is in use by a connected client. */
		accept?: { text: string; value: boolean } | undefined;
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

	const del = (action: string, id: number, confirm?: string) => async () => {
		const r = await postJson('/api/iscsi', { action, id, ...(confirm !== undefined ? { confirm } : {}) });
		return r.ok ? ({ ok: true } as const) : ({ ok: false, message: r.message } as const);
	};

	function deleteTarget(t: IscsiTarget): void {
		ask({
			title: `Delete target ${t.name}`,
			body: t.sessions
				? `${t.name} has ${t.sessions} connected client${t.sessions === 1 ? '' : 's'}: Remora will refuse until they are disconnected.`
				: t.luns.length
					? `${t.name} still presents ${t.luns.length} LUN${t.luns.length === 1 ? '' : 's'}: remove those first.`
					: `Delete the target ${t.iqn}? Clients can no longer log in to it. No data is touched.`,
			type: t.name,
			button: 'Delete target',
			send: async () => {
				const r = await postJson('/api/iscsi', { action: 'target-delete', id: t.id, confirm: typed.trim() });
				return r.ok ? { ok: true } : { ok: false, message: r.message };
			}
		});
	}
	function deleteExtent(e: IscsiExtent): void {
		ask({
			title: `Delete extent ${e.name}`,
			body: e.usedBy.length
				? `${e.name} is still a LUN of ${e.usedBy.map((u) => u.name).join(', ')}: remove it there first.`
				: `Delete the extent ${e.name}? The ${e.type === 'DISK' ? 'zvol' : 'file'} ${e.backing} is kept: only the iSCSI definition goes.`,
			type: e.name,
			button: 'Delete extent',
			send: async () => {
				const r = await postJson('/api/iscsi', { action: 'extent-delete', id: e.id, confirm: typed.trim() });
				return r.ok ? { ok: true } : { ok: false, message: r.message };
			}
		});
	}
	function removeLun(t: IscsiTarget, lun: IscsiTarget['luns'][number]): void {
		ask({
			title: `Remove LUN ${lun.lunid} from ${t.name}`,
			body: `${lun.extentName} stops being offered by ${t.name}. The data stays on the ${lun.extentName} extent.${t.sessions ? ` ${t.sessions} connected client${t.sessions === 1 ? ' is' : 's are'} using this target: a disk they have open goes away.` : ''}`,
			type: t.name,
			button: 'Remove LUN',
			accept: t.sessions ? { text: `I accept that the ${t.sessions} connected client${t.sessions === 1 ? '' : 's'} lose${t.sessions === 1 ? 's' : ''} this disk.`, value: false } : undefined,
			send: async () => {
				const r = await postJson('/api/iscsi', { action: 'lun-remove', id: lun.id, confirm: typed.trim(), acceptDisconnect: acceptDisc });
				return r.ok ? { ok: true } : { ok: false, message: r.message };
			}
		});
	}
	function simpleDelete(what: string, action: string, id: number, body: string): void {
		ask({ title: `Delete ${what}`, body, type: null, button: 'Delete', send: del(action, id) });
	}

	// --- the service: the same controls as the System page, here beside what they affect ---
	let serviceAsk = $state<'start' | 'stop' | 'restart' | null>(null);
	let serviceTyped = $state('');
	const running = $derived(iscsi?.service?.state === 'RUNNING');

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
		const r = await postJson('/api/system/service', { service: 'iscsitarget', action, confirm: serviceTyped.trim() });
		busy = false;
		serviceAsk = null;
		note = r.ok ? { ok: true, text: `iSCSI ${action === 'start' ? 'started' : action === 'stop' ? 'stopped' : 'restarted'}.` } : { ok: false, text: r.message };
		await refresh();
	}
	async function setBoot(enable: boolean): Promise<void> {
		busy = true;
		note = null;
		const r = await postJson('/api/system/service-boot', { service: 'iscsitarget', enable });
		busy = false;
		note = r.ok ? { ok: true, text: enable ? 'iSCSI will start at boot.' : 'iSCSI will no longer start at boot.' } : { ok: false, text: r.message };
		await refresh();
	}

	const portalOf = (id: number) => iscsi?.portals.find((p) => p.id === id);
	const targetNames = (ids: number[]) => ids.map((id) => iscsi?.targets.find((t) => t.id === id)?.name ?? `target ${id}`).join(', ');
</script>

<header class="page-head">
	<div>
		<h1>iSCSI</h1>
		<p class="muted small">Block storage for hypervisors and servers: the targets they log in to, the extents (zvols or files) behind them, the portals they are offered on, who may log in, and who is connected now. Read from the server; admins can change it. A change that would cut a connected client off is refused unless it is accepted.</p>
	</div>
	<div class="actions">
		{#if iscsi}<span class="muted small" title={formatDateTime(iscsi.readAt)}>Read {formatRelative(iscsi.readAt)}</span>{/if}
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

{#if data.problem}
	<p class="panel error" role="alert">Could not read iSCSI: {data.problem}</p>
{/if}

{#if iscsi}
	{#each iscsi.problems as p (p)}<p class="panel error" role="alert">{p}</p>{/each}

	{#if iscsi.notes.length}
		<ul class="panel notes" aria-label="Worth a look">
			{#each iscsi.notes as n (n.text)}<li class={n.tone}>{n.text}</li>{/each}
		</ul>
	{/if}

	{#if note}<p class="panel {note.ok ? 'okmsg' : 'error'}" role="status">{note.text}</p>{/if}

	<section class="panel block" aria-label="Service">
		<h2>Service</h2>
		{#if iscsi.service}
			<div class="row">
				<span class="badge {running ? 'ok' : 'bad'}">{running ? 'Running' : iscsi.service.state === 'STOPPED' ? 'Stopped' : iscsi.service.state}</span>
				<span class="muted small">Starts at boot: {iscsi.service.enabled ? 'yes' : 'no'}</span>
				{#if iscsi.basename}<span class="muted small">Base name <span class="mono">{iscsi.basename}</span>{#if iscsi.port}, port {iscsi.port}{/if}</span>{/if}
				{#if canWrite}
					<span class="spacer"></span>
					{#if running}
						<button type="button" onclick={() => askService('restart')} disabled={busy}>Restart…</button>
						<button type="button" onclick={() => askService('stop')} disabled={busy}>Stop…</button>
					{:else}
						<button type="button" onclick={() => askService('start')} disabled={busy}>Start…</button>
					{/if}
					<button type="button" onclick={() => void setBoot(!iscsi.service!.enabled)} disabled={busy}>{iscsi.service.enabled ? 'Do not start at boot' : 'Start at boot'}</button>
				{/if}
			</div>
			{#if serviceAsk}
				<div class="confirm" role="alertdialog" aria-label="Confirm">
					{#if serviceAsk === 'start'}
						<p>Start the iSCSI service? Targets become reachable on their portals.</p>
					{:else}
						<p>
							{serviceAsk === 'stop' ? 'Stop' : 'Restart'} the iSCSI service? <strong>Every client logged in to a target is disconnected</strong>{serviceAsk === 'restart' ? ' and can log in again in a moment' : ' until it is started again'}. A disk or datastore on a target goes offline, and a hypervisor may pause or fail the machines that use it.
							{#if iscsi.sessions.length}{iscsi.sessions.length} session{iscsi.sessions.length === 1 ? ' is' : 's are'} connected now.{/if}
						</p>
						<label>Type <code>iscsitarget</code> to confirm <input class="mono" bind:value={serviceTyped} autocomplete="off" spellcheck="false" aria-label="Service name" /></label>
					{/if}
					<div class="row">
						<button type="button" onclick={sendService} disabled={busy || (serviceAsk !== 'start' && serviceTyped.trim() !== 'iscsitarget')}>{busy ? 'Working…' : serviceAsk === 'start' ? 'Start' : serviceAsk === 'stop' ? 'Stop' : 'Restart'}</button>
						<button type="button" onclick={() => (serviceAsk = null)} disabled={busy}>Cancel</button>
					</div>
				</div>
			{/if}
		{:else}
			<p class="muted">TrueNAS lists no iSCSI service.</p>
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
			{#if edit.kind === 'target'}<TargetForm {iscsi} target={edit.target} onclose={() => (edit = null)} ondone={done} />
			{:else if edit.kind === 'extent'}<ExtentForm {iscsi} {choices} extent={edit.extent} onclose={() => (edit = null)} ondone={done} />
			{:else if edit.kind === 'lun'}<LunForm {iscsi} target={edit.target} onclose={() => (edit = null)} ondone={done} />
			{:else if edit.kind === 'portal'}<PortalForm {iscsi} {choices} portal={edit.portal} onclose={() => (edit = null)} ondone={done} />
			{:else if edit.kind === 'initiator'}<InitiatorForm {iscsi} group={edit.group} onclose={() => (edit = null)} ondone={done} />
			{:else if edit.kind === 'auth'}<AuthForm {iscsi} cred={edit.cred} onclose={() => (edit = null)} ondone={done} />
			{/if}
		</section>
	{/if}

	<section class="panel block" aria-label="Targets">
		<div class="head"><h2>Targets</h2>{#if canWrite}<button type="button" onclick={() => open({ kind: 'target', target: null })} disabled={busy}>New target…</button>{/if}</div>
		{#if iscsi.targets.length}
			<div class="scroll">
				<table>
					<thead><tr><th>Target</th><th>Offered on</th><th>LUNs</th><th class="num">Clients</th>{#if canWrite}<th></th>{/if}</tr></thead>
					<tbody>
						{#each iscsi.targets as t (t.id)}
							<tr>
								<td>
									<strong>{t.name}</strong>{#if t.alias}<span class="muted small"> {t.alias}</span>{/if}
									<div class="mono muted small">{t.iqn}</div>
								</td>
								<td class="small">
									{#each t.groups as g (g.portal)}
										<div>
											portal {g.portal}{#if portalOf(g.portal)}<span class="muted"> ({portalOf(g.portal)!.listen.map((l) => `${l.ip}:${l.port}`).join(', ')})</span>{/if}
											· {g.initiator === null ? 'any initiator' : `initiators ${g.initiator}`} · {authLabel(g)}
										</div>
									{:else}<span class="bad">none</span>{/each}
								</td>
								<td class="small">
									{#each t.luns as l (l.id)}
										<div><span class="mono">{l.lunid}</span> {l.extentName}{#if canWrite} <button type="button" class="link-button" onclick={() => removeLun(t, l)} disabled={busy}>remove</button>{/if}</div>
									{:else}<span class="muted">none</span>{/each}
								</td>
								<td class="num">{t.sessions || '–'}</td>
								{#if canWrite}
									<td class="acts">
										<button type="button" onclick={() => open({ kind: 'lun', target: t })} disabled={busy}>Add LUN…</button>
										<button type="button" onclick={() => open({ kind: 'target', target: t })} disabled={busy}>Edit…</button>
										<button type="button" onclick={() => deleteTarget(t)} disabled={busy}>Delete…</button>
									</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else}
			<p class="muted">No targets yet. A target needs a portal and an extent: start with those below, then create the target and add the extent to it as a LUN.</p>
		{/if}
	</section>

	<section class="panel block" aria-label="Extents">
		<div class="head"><h2>Extents</h2>{#if canWrite}<button type="button" onclick={() => open({ kind: 'extent', extent: null })} disabled={busy}>New extent…</button>{/if}</div>
		{#if iscsi.extents.length}
			<div class="scroll">
				<table>
					<thead><tr><th>Extent</th><th>Backing</th><th>State</th><th>Presented by</th>{#if canWrite}<th></th>{/if}</tr></thead>
					<tbody>
						{#each iscsi.extents as e (e.id)}
							<tr>
								<td><strong>{e.name}</strong>{#if e.comment}<span class="muted small"> {e.comment}</span>{/if}{#if e.naa}<div class="mono muted small">{e.naa}</div>{/if}</td>
								<td class="small"><span class="muted">{e.type === 'DISK' ? 'zvol' : 'file'}</span> <span class="mono">{e.backing}</span>{#if e.size !== null} <span class="muted">{formatBytes(e.size)}</span>{/if}{#if e.blocksize} <span class="muted">· {e.blocksize} B blocks</span>{/if}</td>
								<td>
									{#if !e.enabled}<span class="badge warn">off</span>{/if}
									{#if e.ro}<span class="badge info">read-only</span>{/if}
									{#if e.locked}<span class="badge bad">locked</span>{/if}
									{#if e.enabled && !e.ro && !e.locked}<span class="badge ok">on</span>{/if}
								</td>
								<td class="small">{#each e.usedBy as u (u.link)}<div>{u.name} <span class="muted">LUN {u.lunid}</span></div>{:else}<span class="muted">not used</span>{/each}</td>
								{#if canWrite}
									<td class="acts">
										<button type="button" onclick={() => open({ kind: 'extent', extent: e })} disabled={busy}>Edit…</button>
										<button type="button" onclick={() => deleteExtent(e)} disabled={busy}>Delete…</button>
									</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else}
			<p class="muted">No extents yet.</p>
		{/if}
	</section>

	<section class="panel block" aria-label="Portals">
		<div class="head"><h2>Portals</h2>{#if canWrite}<button type="button" onclick={() => open({ kind: 'portal', portal: null })} disabled={busy}>New portal…</button>{/if}</div>
		{#if iscsi.portals.length}
			<div class="scroll">
				<table>
					<thead><tr><th>Portal</th><th>Listens on</th><th>Used by</th>{#if canWrite}<th></th>{/if}</tr></thead>
					<tbody>
						{#each iscsi.portals as p (p.id)}
							<tr>
								<td>{p.id}{#if p.comment}<span class="muted small"> {p.comment}</span>{/if}</td>
								<td class="mono small">{p.listen.map((l) => `${l.ip}:${l.port}`).join(', ')}</td>
								<td class="small">{#if p.usedBy.length}{targetNames(p.usedBy)}{:else}<span class="muted">not used</span>{/if}</td>
								{#if canWrite}
									<td class="acts">
										<button type="button" onclick={() => open({ kind: 'portal', portal: p })} disabled={busy}>Edit…</button>
										<button type="button" onclick={() => simpleDelete(`portal ${p.id}`, 'portal-delete', p.id, p.usedBy.length ? `Portal ${p.id} is used by ${targetNames(p.usedBy)}: Remora will refuse until it is taken out of their groups.` : `Delete portal ${p.id}? Nothing uses it.`)} disabled={busy}>Delete…</button>
									</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else}
			<p class="muted">No portals yet. A target is offered on a portal: an address and the port.</p>
		{/if}
	</section>

	<section class="panel block" aria-label="Initiator groups">
		<div class="head"><h2>Initiator groups</h2>{#if canWrite}<button type="button" onclick={() => open({ kind: 'initiator', group: null })} disabled={busy}>New group…</button>{/if}</div>
		{#if iscsi.initiators.length}
			<div class="scroll">
				<table>
					<thead><tr><th>Group</th><th>May log in</th><th>Used by</th>{#if canWrite}<th></th>{/if}</tr></thead>
					<tbody>
						{#each iscsi.initiators as g (g.id)}
							<tr>
								<td>{g.id}{#if g.comment}<span class="muted small"> {g.comment}</span>{/if}</td>
								<td class="mono small">{#if g.initiators.length}{#each g.initiators as i (i)}<div>{i}</div>{/each}{:else}<span class="muted">any initiator</span>{/if}</td>
								<td class="small">{#if g.usedBy.length}{targetNames(g.usedBy)}{:else}<span class="muted">not used</span>{/if}</td>
								{#if canWrite}
									<td class="acts">
										<button type="button" onclick={() => open({ kind: 'initiator', group: g })} disabled={busy}>Edit…</button>
										<button type="button" onclick={() => simpleDelete(`initiator group ${g.id}`, 'initiator-delete', g.id, g.usedBy.length ? `Initiator group ${g.id} is used by ${targetNames(g.usedBy)}: Remora will refuse until it is taken out of their groups.` : `Delete initiator group ${g.id}? Nothing uses it.`)} disabled={busy}>Delete…</button>
									</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else}
			<p class="muted">No initiator groups. Without one a target accepts any initiator that can reach its portal.</p>
		{/if}
	</section>

	<section class="panel block" aria-label="CHAP credentials">
		<div class="head"><h2>CHAP credentials</h2>{#if canWrite}<button type="button" onclick={() => open({ kind: 'auth', cred: null })} disabled={busy}>New credential…</button>{/if}</div>
		<p class="muted small">Secrets are write-only: Remora cannot read them back and never shows, stores or logs them.</p>
		{#if iscsi.auth.length}
			<div class="scroll">
				<table>
					<thead><tr><th>User</th><th class="num">Tag</th><th>Mutual (peer user)</th><th>Protects discovery</th><th>Used by</th>{#if canWrite}<th></th>{/if}</tr></thead>
					<tbody>
						{#each iscsi.auth as a (a.id)}
							<tr>
								<td>{a.user}</td>
								<td class="num">{a.tag}</td>
								<td>{a.peeruser || '–'}</td>
								<td>{a.discovery === 'NONE' ? '–' : a.discovery === 'CHAP' ? 'CHAP' : 'mutual CHAP'}</td>
								<td class="small">{#if a.usedBy.length}{targetNames(a.usedBy)}{:else}<span class="muted">not used</span>{/if}</td>
								{#if canWrite}
									<td class="acts">
										<button type="button" onclick={() => open({ kind: 'auth', cred: a })} disabled={busy}>Edit…</button>
										<button type="button" onclick={() => simpleDelete(`credential ${a.user} (tag ${a.tag})`, 'auth-delete', a.id, `Delete the CHAP credential for ${a.user}? A target that asks for CHAP with tag ${a.tag} cannot be logged in to once its last credential is gone: Remora refuses that while a target uses it.`)} disabled={busy}>Delete…</button>
									</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else}
			<p class="muted">No credentials.</p>
		{/if}
	</section>

	<section class="panel block" aria-label="Sessions">
		<h2>Connected now</h2>
		{#if iscsi.sessions.length}
			<div class="scroll">
				<table>
					<thead><tr><th>Initiator</th><th>Address</th><th>Target</th></tr></thead>
					<tbody>
						{#each iscsi.sessions as s, i (i)}
							<tr><td class="mono small">{s.initiator}{#if s.alias}<span class="muted"> {s.alias}</span>{/if}</td><td class="mono small">{s.address || '–'}</td><td class="small">{s.targetId !== null ? iscsi.targets.find((t) => t.id === s.targetId)?.name : s.target}</td></tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else}
			<p class="muted">{running ? 'Nobody is logged in to a target right now.' : 'The service is not running, so nobody can be connected.'}</p>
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
