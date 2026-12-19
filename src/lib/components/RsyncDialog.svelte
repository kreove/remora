<script lang="ts">
	/**
	 * Makes an rsync task (over SSH, with an SSH connection that exists in TrueNAS) or edits one (description, schedule and options only). Everything is checked here with the
	 * same rules as on the server (lib/rsync-tasks.ts); the server reads again and decides. A task that deletes files needs a tick.
	 */
	import { untrack } from 'svelte';
	import { postJson } from '#lib/write.ts';
	import { choiceFromSchedule, describeSchedule, scheduleFromChoice, scheduleProblem, type SchedulePreset, type TaskSchedule } from '#lib/snapshots.ts';
	import {
		cleanLocalPath,
		cronOf,
		DEFAULT_FLAGS,
		FLAG_LABELS,
		rsyncChangedFields,
		rsyncCreateStaticProblem,
		rsyncEditProblem,
		type RsyncCreateInput,
		type RsyncDirection,
		type RsyncEditInput
	} from '#lib/rsync-tasks.ts';
	import { RSYNC_FLAGS, type RsyncFlag, type RsyncFlags, type SyncTask } from '#lib/sync-tasks.ts';

	interface Choices {
		pools: string[];
		users: string[] | null;
		connections: Array<{ id: number; name: string }> | null;
	}
	interface Props {
		/** The task to edit; leave out to make a new one. */
		task?: SyncTask;
		onclose: () => void;
		/** Called with a line saying what was done. */
		ondone: (text: string) => void;
	}
	let { task, onclose, ondone }: Props = $props();

	const t = untrack(() => task);
	const editing = !!t;
	const first = choiceFromSchedule(t ? (cronOf(t) ?? { minute: '0', hour: '3' }) : { minute: '0', hour: '3' });

	let dialog: HTMLDialogElement | undefined = $state();
	let choices = $state<Choices | null>(null);
	let loadError = $state<string | null>(null);

	let desc = $state(t?.rsync?.desc ?? '');
	let path = $state('');
	let user = $state('');
	let direction = $state<RsyncDirection>('PUSH');
	let remoteHost = $state('');
	let remotePort = $state(22);
	let connectionId = $state(0);
	let remotePath = $state('');
	let enabled = $state(false);
	let flags = $state<RsyncFlags>({ ...(t?.rsync?.flags ?? DEFAULT_FLAGS) });
	let acceptDeletes = $state(false);

	let preset = $state<SchedulePreset>(first.preset);
	let minute = $state(first.minute);
	let hour = $state(first.hour);
	let days = $state<number[]>(first.days);
	let dom = $state(first.dom);
	let custom = $state<TaskSchedule>({ ...first.custom });

	let busy = $state(false);
	let message = $state<string | null>(null);

	$effect(() => {
		dialog?.showModal();
	});
	// The choices (pools, accounts, SSH connections) are only for a new task.
	$effect(() => {
		if (editing) return;
		void (async () => {
			try {
				const res = await fetch('/api/sync-tasks/rsync/choices');
				if (!res.ok) throw new Error(`The server answered ${res.status}.`);
				const c = (await res.json()) as Choices;
				choices = c;
				if (c.connections?.length && !connectionId) connectionId = c.connections[0]!.id;
			} catch (err) {
				loadError = (err as Error).message;
			}
		})();
	});

	const DAYS: Array<[number, string]> = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']];
	const pad = (n: number) => String(n).padStart(2, '0');
	const time = $derived(`${pad(hour)}:${pad(minute)}`);
	function setTime(v: string) {
		const [h, m] = v.split(':').map(Number);
		if (Number.isInteger(h) && Number.isInteger(m)) {
			hour = h!;
			minute = m!;
		}
	}
	const schedule = $derived(scheduleFromChoice({ preset, minute, hour, days, dom, custom }));
	const scheduleError = $derived(preset === 'weekly' && days.length === 0 ? 'Pick at least one day.' : scheduleProblem(schedule));

	const createInput = $derived<RsyncCreateInput>({ path: path.trim(), user: user.trim(), remoteHost: remoteHost.trim(), remotePort, connectionId, remotePath: remotePath.trim(), direction, desc, schedule, flags, enabled, acceptDeletes });
	const editInput = $derived.by((): RsyncEditInput => {
		const i: RsyncEditInput = { id: t?.id ?? 0 };
		if (!t?.rsync) return i;
		if (desc.trim() !== t.rsync.desc) i.desc = desc;
		i.schedule = schedule;
		const f: Partial<RsyncFlags> = {};
		for (const k of RSYNC_FLAGS) if (flags[k] !== t.rsync.flags[k]) f[k] = flags[k];
		if (Object.keys(f).length) i.flags = f;
		if (i.flags?.delete === true) i.acceptDeletes = acceptDeletes;
		return i;
	});

	const needsTick = $derived(editing ? !!(t?.rsync && flags.delete && !t.rsync.flags.delete) : flags.delete);
	const problem = $derived.by((): string | null => {
		if (scheduleError) return scheduleError;
		if (editing) {
			return t ? rsyncEditProblem(editInput, t) : null;
		}
		if (!choices) return 'Reading what this server offers…';
		if (choices.connections !== null && !choices.connections.length) return 'There is no SSH connection yet. Make one in TrueNAS (Credentials, Backup Credentials), or by pushing to another registered server.';
		return rsyncCreateStaticProblem(createInput, choices.pools);
	});
	const changed = $derived(editing && t ? rsyncChangedFields(editInput, t) : []);

	async function save(): Promise<void> {
		if (problem || busy) return;
		busy = true;
		message = null;
		if (editing) {
			const r = await postJson<{ changed?: string[] }>('/api/sync-tasks/rsync/edit', editInput);
			busy = false;
			if (r.ok) ondone(`${t!.name} saved${r.data?.changed?.length ? ` (${r.data.changed.join(', ')})` : ''}.`);
			else message = r.message;
		} else {
			const r = await postJson<{ id?: number | null }>('/api/sync-tasks/rsync/create', createInput);
			busy = false;
			if (r.ok) ondone(`The rsync task ${desc.trim() || cleanLocalPath(path)} was made${enabled ? '' : ' and is switched off: switch it on in the list when you want it to run'}.`);
			else message = r.message;
		}
	}
	const label = (f: RsyncFlag) => FLAG_LABELS[f];
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="rsync-title">
	<form class="body" onsubmit={(e) => (e.preventDefault(), void save())}>
		<h2 id="rsync-title">{editing ? `Edit ${t!.name}` : 'New rsync task'}</h2>
		{#if editing}
			<p class="small muted">
				{t!.direction === 'PUSH' ? 'Sends' : 'Fetches'} <span class="mono">{t!.path}</span> {t!.direction === 'PUSH' ? 'to' : 'from'} <span class="mono">{t!.remote}</span>. The folder, the account, the other end and the direction can't be changed
				here: make a new task for a different one.
			</p>
		{:else}
			<p class="small muted">Copies a folder between this server and another host over SSH, with rsync. It uses an SSH connection that already exists in TrueNAS: Remora makes and keeps no key.</p>
		{/if}

		<label class="field"><span class="small muted">Description (optional)</span><input bind:value={desc} maxlength="200" aria-label="Description" placeholder="what it is for" /></label>

		{#if !editing}
			{#if loadError}<p class="bad small" role="alert">Could not read what this server offers: {loadError}</p>{/if}
			<label class="field">
				<span class="small muted">Folder on this server</span>
				<input bind:value={path} class="mono" spellcheck="false" autocomplete="off" aria-label="Folder on this server" placeholder="/mnt/pool/dataset/folder" />
				{#if choices?.pools.length}<span class="small muted">Pools here: {choices.pools.join(', ')}</span>{/if}
			</label>
			<div class="row">
				<label class="field"><span class="small muted">Direction</span>
					<select bind:value={direction} aria-label="Direction">
						<option value="PUSH">Send it to the other host</option>
						<option value="PULL">Fetch it from the other host into this folder</option>
					</select>
				</label>
				<label class="field"><span class="small muted">Runs as (on this server)</span>
					<input bind:value={user} list="rsync-users" class="wide" autocomplete="off" spellcheck="false" aria-label="Runs as" placeholder="account name" />
					<datalist id="rsync-users">{#each choices?.users ?? [] as u (u)}<option value={u}></option>{/each}</datalist>
				</label>
			</div>
			{#if direction === 'PULL'}
				<p class="small warn">A fetch writes into this folder: files here that the other host does not have are removed if “Delete extra files” is on.</p>
				<p class="small muted">The account above must be able to write in the folder. A dataset made just now belongs to root, so the run would fail with “rsync command returned 23”: change its owner first (Files page, Properties).</p>
			{:else}
				<p class="small muted">The account above must be able to read the folder, and the SSH connection’s user must be able to write at the other end.</p>
			{/if}
			<div class="row">
				<label class="field grow"><span class="small muted">The other host</span><input bind:value={remoteHost} spellcheck="false" autocomplete="off" aria-label="The other host" placeholder="file02.lan or user@file02.lan" /></label>
				<label class="field"><span class="small muted">SSH port</span><input type="number" min="1" max="65535" bind:value={remotePort} class="num" aria-label="SSH port" /></label>
			</div>
			<label class="field"><span class="small muted">SSH connection</span>
				<select bind:value={connectionId} aria-label="SSH connection" disabled={!choices?.connections?.length}>
					{#each choices?.connections ?? [] as c (c.id)}<option value={c.id}>{c.name}</option>{/each}
				</select>
			</label>
			<label class="field"><span class="small muted">Path on the other host</span><input bind:value={remotePath} class="mono" spellcheck="false" autocomplete="off" aria-label="Path on the other host" placeholder="/mnt/pool/dataset/folder" /></label>
		{/if}

		<fieldset>
			<legend class="small muted">When it runs</legend>
			<div class="row">
				<select bind:value={preset} aria-label="How often">
					<option value="hourly">Every hour</option>
					<option value="daily">Every day</option>
					<option value="weekly">On some days of the week</option>
					<option value="monthly">Once a month</option>
					<option value="custom">Custom (cron)</option>
				</select>
				{#if preset === 'hourly'}
					<label class="inline">at minute <input type="number" min="0" max="59" bind:value={minute} class="num" aria-label="Minute" /></label>
				{:else if preset === 'daily' || preset === 'weekly' || preset === 'monthly'}
					<label class="inline">at <input type="time" value={time} oninput={(e) => setTime(e.currentTarget.value)} aria-label="Time" /></label>
				{/if}
				{#if preset === 'monthly'}
					<label class="inline">on day <input type="number" min="1" max="31" bind:value={dom} class="num" aria-label="Day of the month" /></label>
				{/if}
			</div>
			{#if preset === 'weekly'}
				<div class="row days" role="group" aria-label="Days of the week">
					{#each DAYS as [n, name] (n)}
						<label class="check"><input type="checkbox" checked={days.includes(n)} onchange={() => (days = days.includes(n) ? days.filter((x) => x !== n) : [...days, n])} /> {name}</label>
					{/each}
				</div>
			{/if}
			{#if preset === 'custom'}
				<div class="cron">
					{#each [['minute', 'Minute'], ['hour', 'Hour'], ['dom', 'Day of month'], ['month', 'Month'], ['dow', 'Day of week (1 = Mon)']] as [key, name] (key)}
						<label class="field"><span class="muted small">{name}</span><input class="mono" bind:value={custom[key as keyof TaskSchedule]} spellcheck="false" aria-label={name} /></label>
					{/each}
				</div>
			{/if}
			<p class="small {scheduleError ? 'bad' : 'muted'}">{scheduleError ?? `Runs ${describeSchedule(schedule)}.`}</p>
			{#if !editing}<label class="check"><input type="checkbox" bind:checked={enabled} /> Switch it on now (otherwise it is made switched off, and you switch it on in the list)</label>{/if}
		</fieldset>

		<fieldset>
			<legend class="small muted">Options</legend>
			<div class="flags">
				{#each RSYNC_FLAGS as f (f)}
					<label class="check" title={label(f).hint}><input type="checkbox" bind:checked={flags[f]} /> {label(f).label}</label>
				{/each}
			</div>
			{#if needsTick}
				<label class="check warn"><input type="checkbox" bind:checked={acceptDeletes} /> This task deletes files at the destination that the source does not have, and what is deleted is gone. I know.</label>
			{/if}
		</fieldset>

		{#if editing && changed.length}<p class="small muted">Changes: {changed.join(', ')}.</p>{/if}
		{#if problem && problem !== 'Nothing to change.'}<p class="bad small" role="status">{problem}</p>{/if}
		{#if message}<p class="bad small" role="alert">{message}</p>{/if}
		<div class="buttons">
			<span class="spacer"></span>
			<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
			<button type="submit" disabled={busy || !!problem}>{busy ? 'Saving…' : editing ? 'Save' : 'Make the task'}</button>
		</div>
	</form>
</dialog>

<style>
	dialog {
		width: min(640px, calc(100vw - 2rem));
		max-height: calc(100vh - 2rem);
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--panel);
		color: var(--text);
	}
	dialog::backdrop {
		background: #0007;
	}
	.body {
		display: grid;
		gap: 0.8rem;
		padding: 1.25rem;
	}
	h2,
	p {
		margin: 0;
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem;
		align-items: flex-end;
	}
	.field {
		display: grid;
		gap: 0.2rem;
	}
	.grow {
		flex: 1;
		min-width: 12rem;
	}
	.inline {
		display: inline-flex;
		gap: 0.4rem;
		align-items: center;
	}
	.num {
		width: 5rem;
	}
	.wide {
		width: 14rem;
	}
	.days {
		gap: 0.9rem;
	}
	.cron {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
		gap: 0.5rem 0.8rem;
	}
	.flags {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
		gap: 0.35rem 1rem;
	}
	fieldset {
		border: 1px solid var(--border);
		border-radius: 6px;
		margin: 0;
		padding: 0.5rem 0.8rem 0.6rem;
		display: grid;
		gap: 0.4rem;
	}
	.check {
		display: flex;
		gap: 0.4rem;
		align-items: center;
		flex-wrap: wrap;
		font-size: 0.9rem;
	}
	.warn {
		color: var(--warn, inherit);
	}
	.bad {
		color: var(--bad);
	}
	.small {
		font-size: 0.82rem;
	}
	.buttons {
		display: flex;
		gap: 0.5rem;
		align-items: center;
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
	dialog {
		overflow: auto;
	}
</style>
