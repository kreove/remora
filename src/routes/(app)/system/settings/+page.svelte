<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { formatDateTime, formatRelative } from '#lib/format.ts';
	import { href } from '#lib/href.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import {
		allowEntryProblem,
		CUTTING_FIELDS,
		localeProblem,
		MAX_NTP,
		NTP_DEFAULTS,
		ntpChanged,
		ntpDraftOf,
		ntpProblems,
		OLD_TLS,
		POLL_MAX,
		POLL_MIN,
		TLS_VERSIONS,
		webChanged,
		webProblems,
		type NtpDraft,
		type NtpServer,
		type SysSettingsInfo,
		type WebAccess
	} from '#lib/sys-settings.ts';
	import SnmpPanel from '#lib/components/SnmpPanel.svelte';
	import SshPanel from '#lib/components/SshPanel.svelte';
	import UpsPanel from '#lib/components/UpsPanel.svelte';
	import { getViewer } from '#lib/viewer.ts';
	import { postJson } from '#lib/write.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const s = $derived(data.settings);
	const g = $derived(s?.general ?? null);
	let loading = $state(false);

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

	// How Remora reaches the server (admins): needed to say whether a new HTTPS port can be followed.
	let info = $state<SysSettingsInfo | null>(null);
	$effect(() => {
		if (!viewer?.isAdmin) return;
		void (async () => {
			try {
				const r = await fetch('/api/system/settings');
				if (r.ok) info = await r.json();
			} catch {
				/* the page works without it */
			}
		})();
	});

	// ---- time zone and keyboard ----
	let timezone = $state('');
	let kbdmap = $state('');
	let localeBusy = $state(false);
	let localeMsg = $state<{ ok: boolean; text: string } | null>(null);
	const localeChanged = $derived(!!g && (timezone !== g.timezone || kbdmap !== g.kbdmap));
	const localeWhy = $derived(localeProblem('time zone', timezone, s?.timezones ?? null) ?? localeProblem('keyboard layout', kbdmap, s?.keymaps ?? null));

	async function saveLocale(e: SubmitEvent) {
		e.preventDefault();
		if (!g || localeBusy || localeWhy || !localeChanged) return;
		localeBusy = true;
		localeMsg = null;
		const r = await postJson('/api/system/settings', { action: 'locale', ...(timezone !== g.timezone ? { timezone } : {}), ...(kbdmap !== g.kbdmap ? { kbdmap } : {}) });
		localeBusy = false;
		localeMsg = r.ok ? { ok: true, text: 'Saved.' } : { ok: false, text: r.message };
		if (r.ok) await refresh();
	}

	// ---- switches ----
	let usage = $state(false);
	let dsAuth = $state(false);
	let acceptDs = $state(false);
	let swBusy = $state(false);
	let swMsg = $state<{ ok: boolean; text: string } | null>(null);
	const swChanged = $derived(!!g && (usage !== (g.usageCollection ?? false) || dsAuth !== g.dsAuth));
	const dsOff = $derived(!!g && g.dsAuth && !dsAuth);

	async function saveSwitches(e: SubmitEvent) {
		e.preventDefault();
		if (!g || swBusy || !swChanged || (dsOff && !acceptDs)) return;
		swBusy = true;
		swMsg = null;
		const r = await postJson('/api/system/settings', {
			action: 'switches',
			...(usage !== (g.usageCollection ?? false) ? { usageCollection: usage } : {}),
			...(dsAuth !== g.dsAuth ? { dsAuth } : {}),
			acceptDsAuthOff: acceptDs
		});
		swBusy = false;
		swMsg = r.ok ? { ok: true, text: 'Saved.' } : { ok: false, text: r.message };
		if (r.ok) await refresh();
	}

	// ---- NTP servers ----
	let ntpForm = $state<{ id: number | null; draft: NtpDraft; acceptNts: boolean } | null>(null);
	let ntpBusy = $state(false);
	let ntpMsg = $state<{ ok: boolean; text: string } | null>(null);
	let delAsk = $state<{ server: NtpServer; typed: string; acceptLast: boolean } | null>(null);
	const ntpOriginal = $derived(ntpForm?.id != null ? (s?.ntp?.find((n) => n.id === ntpForm!.id) ?? null) : null);
	const ntpWhy = $derived.by((): string | null => {
		if (!ntpForm) return null;
		const p = ntpProblems(ntpForm.draft)[0];
		if (p) return p;
		if (ntpOriginal && ntpChanged(ntpDraftOf(ntpOriginal), ntpForm.draft).length === 0) return 'Nothing is changed yet.';
		if (ntpForm.draft.nts && !(ntpOriginal?.nts) && !ntpForm.acceptNts) return 'Tick the box about NTS.';
		return null;
	});

	function newNtp(): void {
		ntpForm = { id: null, draft: { ...NTP_DEFAULTS }, acceptNts: false };
		ntpMsg = null;
		delAsk = null;
	}
	function editNtp(n: NtpServer): void {
		ntpForm = { id: n.id, draft: ntpDraftOf(n), acceptNts: false };
		ntpMsg = null;
		delAsk = null;
	}
	async function saveNtp(e: SubmitEvent) {
		e.preventDefault();
		if (!ntpForm || ntpWhy || ntpBusy) return;
		ntpBusy = true;
		ntpMsg = null;
		const d = ntpForm.draft;
		let body: Record<string, unknown>;
		if (ntpForm.id === null) body = { action: 'ntp-create', ...d, address: d.address.trim(), acceptNts: ntpForm.acceptNts };
		else {
			const was = ntpDraftOf(ntpOriginal!);
			const fields = ntpChanged(was, d);
			body = { action: 'ntp-update', id: ntpForm.id, acceptNts: ntpForm.acceptNts };
			for (const f of fields) body[f] = f === 'address' ? d.address.trim() : d[f];
		}
		const r = await postJson('/api/system/settings', body);
		ntpBusy = false;
		if (!r.ok) {
			ntpMsg = { ok: false, text: r.message };
			return;
		}
		ntpForm = null;
		ntpMsg = { ok: true, text: 'Saved.' };
		await refresh();
	}
	async function deleteNtp() {
		if (!delAsk || ntpBusy) return;
		ntpBusy = true;
		const r = await postJson('/api/system/settings', { action: 'ntp-delete', id: delAsk.server.id, confirm: delAsk.typed.trim(), acceptLast: delAsk.acceptLast });
		ntpBusy = false;
		ntpMsg = r.ok ? { ok: true, text: 'Deleted.' } : { ok: false, text: r.message };
		if (r.ok) {
			delAsk = null;
			await refresh();
		}
	}

	// ---- web interface access ----
	let web = $state<WebAccess>({ httpPort: 80, httpsPort: 443, httpsRedirect: false, protocols: [], addresses: [], v6addresses: [], allowlist: [] });
	let allowText = $state('');
	let addrText = $state('');
	let addr6Text = $state('');
	let acceptCut = $state(false);
	let webBusy = $state(false);
	let webMsg = $state<{ ok: boolean; text: string } | null>(null);

	function resetWeb(): void {
		if (!g) return;
		web = { httpPort: g.httpPort, httpsPort: g.httpsPort, httpsRedirect: g.httpsRedirect, protocols: [...g.protocols], addresses: [...g.addresses], v6addresses: [...g.v6addresses], allowlist: [...g.allowlist] };
		allowText = g.allowlist.join('\n');
		addrText = g.addresses.join(', ');
		addr6Text = g.v6addresses.join(', ');
		acceptCut = false;
	}
	$effect(() => {
		void g;
		timezone = g?.timezone ?? '';
		kbdmap = g?.kbdmap ?? '';
		usage = g?.usageCollection ?? false;
		dsAuth = g?.dsAuth ?? false;
		acceptDs = false;
		resetWeb();
	});

	const splitList = (t: string, sep: RegExp) => t.split(sep).map((x) => x.trim()).filter(Boolean);
	const draftWeb = $derived<WebAccess>({ ...web, addresses: splitList(addrText, /[,\s]+/), v6addresses: splitList(addr6Text, /[,\s]+/), allowlist: splitList(allowText, /[\n,]+/) });
	const webWhat = $derived(g ? webChanged(g, draftWeb) : []);
	const cutting = $derived(webWhat.filter((w) => CUTTING_FIELDS.includes(w)));
	const webWhy = $derived.by((): string | null => {
		if (!g) return 'The settings could not be read.';
		const p = webProblems(draftWeb, s?.addressChoices?.v4 ?? null, s?.addressChoices?.v6 ?? null);
		if (p) return p;
		if (!webWhat.length) return 'Nothing is changed yet.';
		if (webWhat.includes('HTTPS port') && info && !info.canSetHost) return "Remora reaches this server at an address from its deployment, so it can't follow a new HTTPS port: change the port in TrueNAS.";
		if (cutting.length && !acceptCut) return 'Tick the box to say this may cut you off.';
		return null;
	});
	const oldTls = $derived(draftWeb.protocols.some((p) => OLD_TLS.includes(p)));

	function toggleProto(p: string, on: boolean): void {
		web.protocols = on ? [...web.protocols, p] : web.protocols.filter((x) => x !== p);
	}

	async function saveWeb(e: SubmitEvent) {
		e.preventDefault();
		if (webWhy || webBusy) return;
		webBusy = true;
		webMsg = null;
		const r = await postJson('/api/system/settings', { action: 'web-access', ...draftWeb, acceptCut });
		webBusy = false;
		webMsg = r.ok ? { ok: true, text: 'Changed and confirmed. TrueNAS restarted its web interface.' } : { ok: false, text: r.message };
		if (r.ok) {
			// the page itself may be served through a changed port: look again
			await refresh();
		}
	}
	const allowBad = $derived(draftWeb.allowlist.map(allowEntryProblem).find((p) => p !== null) ?? null);
</script>

<header class="page-head">
	<div>
		<h1>System settings</h1>
		<p class="muted small">Time zone and keyboard, time servers, how the web interface is reached, and two switches. Services are on the <a href={href('/system')}>System</a> page.</p>
	</div>
	<div class="actions">
		{#if s}<span class="muted small" title={formatDateTime(s.readAt)}>Read {formatRelative(s.readAt)}</span>{/if}
		<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	</div>
</header>

{#if data.problem}<p class="panel error" role="alert">Could not read the system settings: {data.problem}</p>{/if}

{#if s}
	{#each s.problems as p (p)}<p class="panel error" role="alert">{p}</p>{/each}

	{#if g}
		<section class="panel block" aria-label="Time zone and keyboard">
			<h2>Time zone and keyboard</h2>
			<form onsubmit={saveLocale} class="form">
				<fieldset disabled={!canWrite || localeBusy}>
					<div class="row">
						<label>
							Time zone
							{#if s.timezones}
								<select bind:value={timezone}>
									{#each s.timezones as c (c.id)}<option value={c.id}>{c.label}</option>{/each}
								</select>
							{:else}
								<input type="text" value={g.timezone} disabled />
							{/if}
						</label>
						<label>
							Keyboard layout
							{#if s.keymaps}
								<select bind:value={kbdmap}>
									{#each s.keymaps as c (c.id)}<option value={c.id}>{c.label}</option>{/each}
								</select>
							{:else}
								<input type="text" value={g.kbdmap} disabled />
							{/if}
						</label>
					</div>
				</fieldset>
				{#if canWrite}
					<div class="row end">
						<button type="submit" disabled={localeBusy || !!localeWhy || !localeChanged}>{localeBusy ? 'Saving…' : 'Save'}</button>
						{#if localeMsg}<span class={localeMsg.ok ? 'ok' : 'error-text'} role="status">{localeMsg.text}</span>{/if}
					</div>
				{/if}
			</form>
			<p class="muted small">The time zone sets how TrueNAS shows and schedules times (snapshot tasks, scrubs); the keyboard layout is the console's.</p>
		</section>
	{/if}

	<section class="panel block" aria-label="NTP servers">
		<div class="sec-head">
			<h2>Time servers (NTP)</h2>
			{#if canWrite && s.ntp}<button type="button" onclick={newNtp} disabled={s.ntp.length >= MAX_NTP || ntpBusy}>Add server…</button>{/if}
		</div>
		{#if s.ntp === null}
			<p class="muted">The time servers could not be read.</p>
		{:else if s.ntp.length === 0}
			<p class="muted">No time server is set, so the clock is not kept right.</p>
		{:else}
			<div class="table-wrap">
				<table>
					<thead><tr><th>Address</th><th>Poll</th><th>Options</th>{#if canWrite}<th></th>{/if}</tr></thead>
					<tbody>
						{#each s.ntp as n (n.id)}
							<tr>
								<td class="mono">{n.address}</td>
								<td class="muted small">every {2 ** n.minpoll} to {2 ** n.maxpoll} s</td>
								<td class="muted small">{[n.prefer ? 'preferred' : '', n.iburst ? 'iburst' : '', n.burst ? 'burst' : '', n.nts ? 'NTS' : ''].filter(Boolean).join(', ') || '–'}</td>
								{#if canWrite}
									<td class="acts">
										<button type="button" onclick={() => editNtp(n)} disabled={ntpBusy}>Edit…</button>
										<button type="button" onclick={() => ((delAsk = { server: n, typed: '', acceptLast: false }), (ntpForm = null), (ntpMsg = null))} disabled={ntpBusy}>Delete…</button>
									</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}

		{#if ntpForm}
			<form onsubmit={saveNtp} class="form group">
				<h3>{ntpForm.id === null ? 'Add a time server' : `Change ${ntpOriginal?.address ?? 'the time server'}`}</h3>
				<div class="row">
					<label>
						Address
						<input type="text" bind:value={ntpForm.draft.address} placeholder="pool.ntp.org" autocomplete="off" />
					</label>
					<label class="narrow">
						Minimum poll
						<input type="number" min={POLL_MIN} max={POLL_MAX} bind:value={ntpForm.draft.minpoll} />
					</label>
					<label class="narrow">
						Maximum poll
						<input type="number" min={POLL_MIN} max={POLL_MAX} bind:value={ntpForm.draft.maxpoll} />
					</label>
				</div>
				<p class="muted small">Polls are powers of two of seconds, {POLL_MIN} to {POLL_MAX}: 6 is every minute, 10 about every 17 minutes.</p>
				<label class="check"><input type="checkbox" bind:checked={ntpForm.draft.prefer} /><span>Prefer this server</span></label>
				<label class="check"><input type="checkbox" bind:checked={ntpForm.draft.iburst} /><span>Burst at start (iburst): quicker first sync</span></label>
				<label class="check"><input type="checkbox" bind:checked={ntpForm.draft.burst} /><span>Burst while reachable (burst): only for servers you run yourself</span></label>
				<label class="check"><input type="checkbox" bind:checked={ntpForm.draft.nts} /><span>Use NTS (authenticated time)</span></label>
				{#if ntpForm.draft.nts && !ntpOriginal?.nts}
					<label class="check warn"><input type="checkbox" bind:checked={ntpForm.acceptNts} /><span>Once one server uses NTS, TrueNAS ignores every server without it, those it gets from DHCP too, and stops adjusting the clock if no NTS server answers.</span></label>
				{/if}
				<div class="row end">
					<button type="submit" disabled={ntpBusy || !!ntpWhy}>{ntpBusy ? 'Saving…' : 'Save'}</button>
					<button type="button" onclick={() => (ntpForm = null)} disabled={ntpBusy}>Cancel</button>
					{#if ntpWhy}<span class="muted small">{ntpWhy}</span>{/if}
				</div>
			</form>
		{/if}

		{#if delAsk}
			<form onsubmit={(e) => (e.preventDefault(), deleteNtp())} class="form group">
				<h3>Delete {delAsk.server.address}</h3>
				<label>
					Type the address to confirm
					<input type="text" bind:value={delAsk.typed} autocomplete="off" />
				</label>
				{#if s.ntp?.length === 1}
					<label class="check warn"><input type="checkbox" bind:checked={delAsk.acceptLast} /><span>This is the only time server: without one the clock is not kept right.</span></label>
				{/if}
				<div class="row end">
					<button type="submit" disabled={ntpBusy || delAsk.typed.trim() !== delAsk.server.address || (s.ntp?.length === 1 && !delAsk.acceptLast)}>{ntpBusy ? 'Deleting…' : 'Delete'}</button>
					<button type="button" onclick={() => (delAsk = null)} disabled={ntpBusy}>Cancel</button>
				</div>
			</form>
		{/if}
		{#if ntpMsg}<p class={ntpMsg.ok ? 'ok' : 'error-text'} role="status">{ntpMsg.text}</p>{/if}
	</section>

	{#if g}
		<section class="panel block" aria-label="Web interface access">
			<h2>Web interface access</h2>
			<p class="muted small">
				Certificate: <strong>{g.certificateName ?? 'not shown to this key'}</strong> (changed on the <a href={href('/network')}>Network</a> page).
				{#if info}Remora reaches this server at <span class="mono">{info.host}</span>{#if !info.canSetHost}, an address from its deployment that it can't change{/if}.{/if}
			</p>
			<form onsubmit={saveWeb} class="form">
				<fieldset disabled={!canWrite || webBusy}>
					<div class="row">
						<label class="narrow">
							HTTPS port
							<input type="number" min="1" max="65535" bind:value={web.httpsPort} />
						</label>
						<label class="narrow">
							HTTP port
							<input type="number" min="1" max="65535" bind:value={web.httpPort} />
						</label>
					</div>
					<label class="check"><input type="checkbox" bind:checked={web.httpsRedirect} /><span>Send HTTP visitors on to HTTPS</span></label>
					<div class="group">
						<div class="row">
							<label>
								Listen on (IPv4)
								<input type="text" bind:value={addrText} placeholder="0.0.0.0" autocomplete="off" />
							</label>
							<label>
								Listen on (IPv6)
								<input type="text" bind:value={addr6Text} placeholder="::" autocomplete="off" />
							</label>
						</div>
						{#if s.addressChoices}<p class="muted small">This server has: {[...s.addressChoices.v4, ...s.addressChoices.v6].join(', ')}. Separate several with commas.</p>{/if}
					</div>
					<fieldset class="trains">
						<legend>TLS versions</legend>
						{#each TLS_VERSIONS as p (p)}
							<label class="check"><input type="checkbox" checked={web.protocols.includes(p)} onchange={(e) => toggleProto(p, e.currentTarget.checked)} /><span>{p.replace('TLSv', 'TLS ')}</span></label>
						{/each}
					</fieldset>
					{#if oldTls}<p class="warn small">TLS 1.0 and 1.1 are old and broken; only turn them on for a client that needs them.</p>{/if}
					<label>
						Allow list (one address or network per line; empty lets every address in)
						<textarea rows="3" bind:value={allowText} placeholder="10.0.0.0/8"></textarea>
					</label>
					{#if allowBad}<p class="warn small">{allowBad}</p>{/if}
				</fieldset>
				{#if canWrite}
					{#if cutting.length}
						<label class="check warn"><input type="checkbox" bind:checked={acceptCut} /><span>Changing the {cutting.join(', ')} can cut you and Remora off. TrueNAS undoes the change by itself after about three minutes unless Remora can reach the server afterwards and confirms it.</span></label>
					{/if}
					<div class="row end">
						<button type="submit" disabled={webBusy || !!webWhy}>{webBusy ? 'Applying… this takes up to a minute' : 'Apply'}</button>
						<button type="button" onclick={resetWeb} disabled={webBusy || !webWhat.length}>Reset</button>
						{#if webWhy && webWhat.length}<span class="muted small">{webWhy}</span>{/if}
					</div>
					{#if webMsg}<p class={webMsg.ok ? 'ok' : 'error-text'} role="status">{webMsg.text}</p>{/if}
				{/if}
			</form>
		</section>

		<section class="panel block" aria-label="Usage data and directory logins">
			<h2>Usage data and directory logins</h2>
			<form onsubmit={saveSwitches} class="form">
				<fieldset disabled={!canWrite || swBusy}>
					<label class="check"><input type="checkbox" bind:checked={usage} /><span>Send anonymous usage statistics to iXsystems{#if g.usageCollection === null} <span class="muted small">(never chosen on this server)</span>{/if}</span></label>
					<label class="check"><input type="checkbox" bind:checked={dsAuth} /><span>Let directory users sign in to TrueNAS and its API (directory logins; TrueNAS asks for an Enterprise licence for this)</span></label>
					{#if dsOff}
						<label class="check warn"><input type="checkbox" bind:checked={acceptDs} /><span>Directory users that hold privileges can no longer sign in to TrueNAS or use its API.</span></label>
					{/if}
				</fieldset>
				{#if canWrite}
					<div class="row end">
						<button type="submit" disabled={swBusy || !swChanged || (dsOff && !acceptDs)}>{swBusy ? 'Saving…' : 'Save'}</button>
						{#if swMsg}<span class={swMsg.ok ? 'ok' : 'error-text'} role="status">{swMsg.text}</span>{/if}
					</div>
				{/if}
			</form>
		</section>
	{/if}
{/if}

{#if data.ssh}<SshPanel ssh={data.ssh} {canWrite} />{/if}
{#if data.ups}<UpsPanel ups={data.ups} {canWrite} />{/if}
{#if data.snmp}<SnmpPanel snmp={data.snmp} {canWrite} />{/if}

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
	.row,
	.sec-head {
		display: flex;
		align-items: flex-end;
		gap: 0.6rem;
		flex-wrap: wrap;
	}
	.actions {
		align-items: center;
		justify-content: flex-end;
	}
	.sec-head {
		align-items: center;
		justify-content: space-between;
	}
	.sec-head h2,
	h3 {
		margin: 0;
	}
	h3 {
		font-size: 0.95rem;
	}
	.row.end {
		align-items: center;
	}
	.row label {
		flex: 1 1 14rem;
	}
	.row label.narrow {
		flex: 0 0 8rem;
	}
	.small {
		font-size: 0.8rem;
	}
	.form {
		display: grid;
		gap: 0.8rem;
		margin-top: 0.6rem;
	}
	fieldset {
		border: 0;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.8rem;
		min-width: 0;
	}
	fieldset.trains {
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.5rem 0.8rem;
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem 1.4rem;
	}
	.trains legend {
		font-size: 0.85rem;
		font-weight: 600;
		padding: 0 0.3rem;
	}
	.group {
		display: grid;
		gap: 0.6rem;
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.7rem 0.8rem;
	}
	label {
		display: grid;
		gap: 0.3rem;
		font-size: 0.85rem;
		font-weight: 600;
	}
	.check {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
		font-weight: 400;
	}
	.check input {
		margin-top: 0.2rem;
	}
	.warn {
		color: var(--warn, var(--text));
	}
	.ok {
		color: var(--ok, var(--text));
		font-size: 0.85rem;
	}
	.error-text {
		color: var(--bad, #c00);
		font-size: 0.85rem;
	}
	.acts {
		white-space: nowrap;
		text-align: right;
	}
	input[type='text'],
	input[type='number'],
	select,
	textarea {
		font: inherit;
		width: 100%;
		box-sizing: border-box;
	}
	.table-wrap {
		overflow-x: auto;
		margin-top: 0.5rem;
	}
</style>
