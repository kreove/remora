<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { formatDateTime, formatRelative } from '#lib/format.ts';
	import { ALERT_LEVELS, DEFAULT_CONFIG, EVENT_KINDS, EVENT_LABELS, parseConfig, SECURITY, SECURITY_LABELS, splitAddresses, WEEKDAYS, type NotifyView } from '#lib/notify.ts';
	import { postJson } from '#lib/write.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const serverName = $derived(data.servers.find((s) => s.id === data.serverId)?.name ?? data.serverId);

	// The form starts from what is stored; saving reloads it. The password is write-only.
	const start = $derived(data.view);
	let enabled = $state(false);
	let host = $state('');
	let port = $state(587);
	let security = $state<(typeof SECURITY)[number]>('starttls');
	let username = $state('');
	let from = $state('');
	let to = $state('');
	let events = $state({ ...DEFAULT_CONFIG.events });
	let minAlertLevel = $state<(typeof ALERT_LEVELS)[number]>('WARNING');
	let tellWhenCleared = $state(true);
	let weekly = $state({ ...DEFAULT_CONFIG.weekly });
	let password = $state('');
	let clearPassword = $state(false);

	// The form is refilled only when what is stored really changed (a test message reloads the page data but must not wipe what is typed).
	let loadedFor = ''; // plain on purpose: the effect below must not depend on it
	$effect(() => {
		const v = start;
		const key = JSON.stringify([v.config, v.passwordSet]);
		if (loadedFor === key) return;
		loadedFor = key;
		const c = v.config;
		enabled = c.enabled;
		host = c.host;
		port = c.port;
		security = c.security;
		username = c.username;
		from = c.from;
		to = c.to.join('\n');
		events = { ...c.events };
		minAlertLevel = c.minAlertLevel;
		tellWhenCleared = c.tellWhenCleared;
		weekly = { ...c.weekly };
		password = '';
		clearPassword = false;
	});

	const body = $derived({ enabled, host, port: Number(port), security, username, from, to: splitAddresses(to), events, minAlertLevel, tellWhenCleared, weekly: { ...weekly, day: Number(weekly.day), hour: Number(weekly.hour) } });
	const problems = $derived(parseConfig(body).problems);
	const needsPassword = $derived(!!username.trim() && !(password || (start.passwordSet && !clearPassword)));

	let busy = $state(false);
	let note = $state<{ ok: boolean; text: string } | null>(null);

	async function save(event: Event): Promise<void> {
		event.preventDefault();
		busy = true;
		note = null;
		const r = await postJson('/api/notifications', { ...body, ...(password ? { password } : {}), ...(clearPassword ? { clearPassword: true } : {}) });
		busy = false;
		if (r.ok) {
			note = { ok: true, text: enabled ? 'Saved. Notifications are on.' : 'Saved. Notifications are off.' };
			password = '';
			clearPassword = false;
			await invalidateAll();
		} else note = { ok: false, text: r.message };
	}

	async function test(): Promise<void> {
		busy = true;
		note = null;
		const r = await postJson('/api/notifications/test', { ...body, ...(password ? { password } : {}) });
		busy = false;
		note = r.ok ? { ok: true, text: `A test message was sent to ${body.to.join(', ')}. Check that it arrived.` } : { ok: false, text: r.message };
		await invalidateAll();
	}

	async function sendSummary(): Promise<void> {
		busy = true;
		note = null;
		const r = await postJson('/api/notifications/summary');
		busy = false;
		note = r.ok ? { ok: true, text: 'The weekly summary was sent to the saved recipients.' } : { ok: false, text: r.message };
		await invalidateAll();
	}

	const disabledReason = $derived(!start.configured ? start.problem : start.problem);
</script>

<header class="page-head">
	<div>
		<h1>Notifications</h1>
		<p class="muted small">Remora emails admins when something needs a look, so nobody has to keep a page open. Checked every minute.</p>
		{#if data.servers.length > 1}
			<p class="muted small">These settings apply to all {data.servers.length} servers. Each server is watched on its own, and every message names the server it is about. The weekly summary and the list of recent messages below are for <strong>{serverName}</strong>, the server you are looking at.</p>
		{/if}
	</div>
</header>

{#if !start.configured || start.problem}
	<p class="panel notice bad" role="alert">{disabledReason}</p>
{/if}

<form class="panel form" onsubmit={save} aria-label="Email notification settings">
	<label class="check big"><input type="checkbox" bind:checked={enabled} disabled={!start.configured || !!start.problem} /> <strong>Send email notifications</strong></label>

	<fieldset disabled={!start.configured || !!start.problem}>
		<legend>Mail server</legend>
		<div class="grid">
			<label>Server <input bind:value={host} placeholder="smtp.example.dk" autocomplete="off" spellcheck="false" /></label>
			<label>Port <input type="number" min="1" max="65535" bind:value={port} class="short" /></label>
			<label class="wide">Encryption
				<select bind:value={security}>
					{#each SECURITY as s (s)}<option value={s}>{SECURITY_LABELS[s]}</option>{/each}
				</select>
			</label>
			<label>User name <input bind:value={username} autocomplete="off" spellcheck="false" placeholder="empty: the server needs no sign-in" /></label>
			<label>Password
				<input type="password" bind:value={password} autocomplete="new-password" placeholder={start.passwordSet ? 'stored: leave empty to keep it' : 'not set'} disabled={clearPassword} />
			</label>
		</div>
		{#if start.passwordSet}
			<label class="check small"><input type="checkbox" bind:checked={clearPassword} /> Remove the stored password</label>
		{/if}
		<p class="muted small">The password is kept on Remora's data volume and is never shown again. It is not written to the audit log.</p>
		{#if needsPassword}<p class="bad small">A user name needs a password.</p>{/if}
	</fieldset>

	<fieldset disabled={!start.configured || !!start.problem}>
		<legend>Messages</legend>
		<div class="grid">
			<label>From <input type="email" bind:value={from} placeholder="remora@example.dk" autocomplete="off" /></label>
			<label class="wide">To (one address per line)
				<textarea rows="3" bind:value={to} placeholder="kim@example.dk" spellcheck="false"></textarea>
			</label>
		</div>
	</fieldset>

	<fieldset disabled={!start.configured || !!start.problem}>
		<legend>Tell me when</legend>
		{#each EVENT_KINDS as kind (kind)}
			<label class="check"><input type="checkbox" bind:checked={events[kind]} /> <span><strong>{EVENT_LABELS[kind].label}</strong> <span class="muted small">{EVENT_LABELS[kind].hint}</span></span></label>
		{/each}
		<label class="inline">Lowest TrueNAS alert level to report
			<select bind:value={minAlertLevel} disabled={!events.alerts}>
				{#each ALERT_LEVELS as l (l)}<option value={l}>{l.toLowerCase()}</option>{/each}
			</select>
		</label>
		<label class="check"><input type="checkbox" bind:checked={tellWhenCleared} /> Also send a message when a problem has gone away</label>
		<p class="muted small">
			Each problem is mailed once, when it has been there for two checks in a row, again if a pool gets worse, and once more when it is resolved. What is already wrong when you switch
			this on is noted but not mailed.
		</p>
	</fieldset>

	<fieldset disabled={!start.configured || !!start.problem}>
		<legend>Weekly summary</legend>
		<label class="check"><input type="checkbox" bind:checked={weekly.enabled} /> Send a summary once a week: how full each pool is and how fast it grows, what needs a look, and what has an update</label>
		<div class="grid">
			<label>Day
				<select bind:value={weekly.day} disabled={!weekly.enabled}>
					{#each WEEKDAYS as name, i (name)}<option value={i}>{name}</option>{/each}
				</select>
			</label>
			<label>Hour (0-23)
				<input type="number" min="0" max="23" bind:value={weekly.hour} class="short" disabled={!weekly.enabled} />
			</label>
			<label>Time zone
				<input bind:value={weekly.timezone} disabled={!weekly.enabled} spellcheck="false" placeholder="Europe/Copenhagen" />
			</label>
		</div>
		<p class="muted small">Needs the mail settings above and "Send email notifications" switched on. Switching it on counts from now: the Monday that has just passed is not sent late.</p>
		<div class="buttons"><button type="button" onclick={sendSummary} disabled={busy || !start.configured || !!start.problem || !start.config.enabled} title="Sends the summary to the saved recipients now">{data.servers.length > 1 ? `Send the summary for ${serverName} now` : 'Send the summary now'}</button></div>
	</fieldset>

	{#if problems.length && (enabled || host || from || to)}<ul class="bad small problems">{#each problems as p (p)}<li>{p}</li>{/each}</ul>{/if}
	{#if note}<p class="small {note.ok ? 'ok' : 'bad'}" role="status">{note.text}</p>{/if}

	<div class="buttons">
		<button type="submit" class="primary" disabled={busy || !start.configured || !!start.problem || problems.length > 0 || needsPassword}>{busy ? 'Working…' : 'Save'}</button>
		<button type="button" onclick={test} disabled={busy || !start.configured || !!start.problem || !host || !from || !body.to.length || needsPassword} title="Sends one message with the settings above, without saving them">Send a test message</button>
	</div>
</form>

<section class="panel block" aria-label="What was sent">
	<h2>Recent messages</h2>
	{#if start.status.log.length}
		<ul class="log">
			{#each start.status.log as e (e.at + e.subject)}
				<li>
					<span class="badge {e.outcome === 'sent' ? 'ok' : 'bad'}">{e.outcome}</span>
					<span class="muted small" title={formatDateTime(e.at)}>{formatRelative(e.at)}</span>
					<span>{e.subject}</span>
					{#if e.error}<span class="bad small">{e.error}</span>{/if}
				</li>
			{/each}
		</ul>
	{:else}
		<p class="muted small">Nothing has been sent since Remora started.</p>
	{/if}
	<p class="muted small">
		{#if start.status.lastCheck}Last check {formatRelative(start.status.lastCheck)}; {/if}{start.status.active} problem{start.status.active === 1 ? ' is' : 's are'} being watched. A failed message is tried again after ten minutes.
	</p>
</section>

<style>
	.page-head {
		margin-bottom: 0.8rem;
	}
	.page-head h1 {
		margin: 0;
	}
	.page-head p {
		margin: 0.2rem 0 0;
		max-width: 60ch;
	}
	.small {
		font-size: 0.82rem;
	}
	.notice {
		padding: 0.7rem 1rem;
		margin-bottom: 1rem;
	}
	.form {
		display: grid;
		gap: 1rem;
		padding: 1rem 1.2rem;
		margin-bottom: 1.1rem;
		max-width: 52rem;
	}
	fieldset {
		display: grid;
		gap: 0.6rem;
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 0.8rem 1rem;
		margin: 0;
		min-width: 0;
	}
	legend {
		padding: 0 0.4rem;
		font-weight: 600;
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
		gap: 0.7rem 1rem;
	}
	.grid label,
	.inline {
		display: grid;
		gap: 0.2rem;
		font-size: 0.85rem;
	}
	.grid .wide {
		grid-column: 1 / -1;
	}
	.inline {
		display: flex;
		align-items: center;
		gap: 0.6rem;
	}
	input,
	select,
	textarea {
		font: inherit;
		min-width: 0;
		max-width: 100%;
	}
	.short {
		width: 6rem;
	}
	.check {
		display: flex;
		gap: 0.5rem;
		align-items: flex-start;
		font-size: 0.9rem;
	}
	.check.big {
		font-size: 1rem;
	}
	.problems {
		margin: 0;
		padding-left: 1.2rem;
	}
	.buttons {
		display: flex;
		gap: 0.6rem;
		flex-wrap: wrap;
	}
	.bad {
		color: var(--bad);
	}
	.ok {
		color: var(--ok, #2f9e44);
	}
	.block {
		display: grid;
		gap: 0.6rem;
		padding: 1rem 1.2rem;
		max-width: 52rem;
	}
	.block h2,
	.block p {
		margin: 0;
	}
	.log {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.35rem;
	}
	.log li {
		display: flex;
		gap: 0.6rem;
		align-items: baseline;
		flex-wrap: wrap;
	}
</style>
