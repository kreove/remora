<script lang="ts">
	/**
	 * Edits one replication task: name, how it is triggered, what happens to old snapshots on the target, the target's read-only property, compression, speed limit,
	 * retries and holding of pending snapshots. Only what changed is sent; the server reads the task again and checks everything (lib/replication-edit.ts).
	 * The route (sources, target, SSH connection) is not editable: make a new task for a different one.
	 */
	import { untrack } from 'svelte';
	import { postJson } from '#lib/write.ts';
	import { choiceFromSchedule, describeSchedule, scheduleFromChoice, scheduleProblem, LIFETIME_UNITS, MAX_LIFETIME_VALUE, type LifetimeUnit, type SchedulePreset, type TaskSchedule } from '#lib/snapshots.ts';
	import {
		COMPRESSIONS,
		editProblem,
		hasBoundSnapshotTasks,
		MAX_RETRIES,
		READONLY_MODES,
		retentionMayRemove,
		retentionOf,
		scheduleOf,
		type Compression,
		type ReadonlyMode,
		type ReplicationEditInput,
		type RetentionPolicy
	} from '#lib/replication-edit.ts';
	import type { ReplicationTask } from '#lib/replication.ts';

	interface Props {
		task: ReplicationTask;
		/** The other tasks' names, so a clash shows before the server says so. */
		others: string[];
		onclose: () => void;
		/** Called with a line saying what was done. */
		ondone: (text: string) => void;
	}
	let { task, others, onclose, ondone }: Props = $props();

	const t = untrack(() => task);
	const bound = hasBoundSnapshotTasks(t);
	const startRetention = retentionOf(t);
	const startSchedule = scheduleOf(t);
	const first = choiceFromSchedule(startSchedule ?? { minute: '0', hour: '0' });
	const MIB = 1024 * 1024;
	const speedText = (n: number | null): string => (n === null ? '' : String(Math.round((n / MIB) * 100) / 100));
	const startSpeed = speedText(t.speedLimit);

	let dialog: HTMLDialogElement | undefined = $state();
	let name = $state(t.name);
	let auto = $state(t.auto);
	let preset = $state<SchedulePreset>(first.preset);
	let minute = $state(first.minute);
	let hour = $state(first.hour);
	let days = $state<number[]>(first.days);
	let dom = $state(first.dom);
	let custom = $state<TaskSchedule>({ ...first.custom });
	let policy = $state<RetentionPolicy>(startRetention.policy);
	let lifeValue = $state(startRetention.value ?? 2);
	let lifeUnit = $state<LifetimeUnit>(startRetention.unit ?? 'WEEK');
	let readonlyMode = $state<ReadonlyMode>((READONLY_MODES as readonly string[]).includes(t.readonly) ? (t.readonly as ReadonlyMode) : 'SET');
	let compression = $state<Compression | ''>(t.compression && (COMPRESSIONS as readonly string[]).includes(t.compression) ? (t.compression as Compression) : '');
	let speed = $state(startSpeed);
	let retries = $state(t.retries);
	let holdPending = $state(t.holdPending);
	let acceptRetention = $state(false);
	let busy = $state(false);
	let message = $state<string | null>(null);

	$effect(() => {
		dialog?.showModal();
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
	const scheduleError = $derived(auto && !bound ? (preset === 'weekly' && days.length === 0 ? 'Pick at least one day.' : scheduleProblem(schedule)) : null);
	const speedBytes = $derived(speed.trim() === '' ? null : Math.round(Number(speed) * MIB));
	const speedError = $derived(speed.trim() !== '' && (!Number.isFinite(Number(speed)) || Number(speed) <= 0) ? 'The speed limit is a number of MiB per second, or empty for no limit.' : null);

	const retention = $derived(policy === 'CUSTOM' ? { policy, value: lifeValue, unit: lifeUnit } : { policy });
	const mayRemove = $derived(retentionMayRemove(startRetention, retention));

	/** Only what differs from the task as it is now. */
	const input = $derived.by((): ReplicationEditInput => {
		const i: ReplicationEditInput = { id: t.id };
		if (name.trim() !== t.name) i.name = name;
		if (auto !== t.auto) i.auto = auto;
		if (auto && !bound) i.schedule = schedule;
		if (JSON.stringify(retention) !== JSON.stringify(startRetention)) i.retention = retention;
		if (readonlyMode !== t.readonly) i.readonly = readonlyMode;
		if (t.transport === 'SSH') {
			if ((compression || null) !== t.compression) i.compression = compression || null;
			if (speed !== startSpeed) i.speedLimit = speedBytes;
		}
		if (retries !== t.retries) i.retries = retries;
		if (holdPending !== t.holdPending) i.holdPending = holdPending;
		if (mayRemove) i.acceptRetention = acceptRetention;
		return i;
	});
	const problem = $derived(speedError ?? scheduleError ?? editProblem(input, t, others));

	async function save(): Promise<void> {
		if (problem || busy) return;
		busy = true;
		message = null;
		const r = await postJson<{ changed?: string[] }>('/api/replication/edit', input);
		busy = false;
		if (r.ok) ondone(`${t.name} saved${r.data?.changed?.length ? ` (${r.data.changed.join(', ')})` : ''}.`);
		else message = r.message;
	}
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="repledit-title">
	<form class="body" onsubmit={(e) => (e.preventDefault(), void save())}>
		<h2 id="repledit-title">Edit {t.name}</h2>
		<p class="small muted">Sends {t.sourceDatasets.join(', ')} to {t.targetDataset}{t.peer.host ? ` on ${t.peer.host}` : ''}. The route can't be changed here: make a new task for a different one.</p>

		<label class="field"><span class="small muted">Name</span><input bind:value={name} maxlength="100" aria-label="Name" /></label>

		<fieldset>
			<legend class="small muted">When it runs</legend>
			<label class="check"><input type="radio" name="trigger" checked={!auto} onchange={() => (auto = false)} /> Only when run by hand</label>
			<label class="check"><input type="radio" name="trigger" checked={auto} onchange={() => (auto = true)} /> {bound ? `Automatically, after its snapshot tasks run (${t.snapshotTasks.map((s) => s.dataset).join(', ')})` : 'Automatically, on a schedule'}</label>
			{#if auto && !bound}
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
						{#each DAYS as [n, label] (n)}
							<label class="check"><input type="checkbox" checked={days.includes(n)} onchange={() => (days = days.includes(n) ? days.filter((x) => x !== n) : [...days, n])} /> {label}</label>
						{/each}
					</div>
				{/if}
				{#if preset === 'custom'}
					<div class="cron">
						{#each [['minute', 'Minute'], ['hour', 'Hour'], ['dom', 'Day of month'], ['month', 'Month'], ['dow', 'Day of week (1 = Mon)'], ['begin', 'Window from'], ['end', 'Window to']] as [key, label] (key)}
							<label class="field"><span class="muted small">{label}</span><input class="mono" bind:value={custom[key as keyof TaskSchedule]} spellcheck="false" aria-label={label} /></label>
						{/each}
					</div>
				{/if}
				<p class="small {scheduleError ? 'bad' : 'muted'}">{scheduleError ?? `Runs ${describeSchedule(schedule)}.`}</p>
			{/if}
		</fieldset>

		<fieldset>
			<legend class="small muted">Old snapshots on the target</legend>
			<label class="check"><input type="radio" name="retention" checked={policy === 'SOURCE'} onchange={() => (policy = 'SOURCE')} /> Remove what the source no longer has</label>
			<label class="check"><input type="radio" name="retention" checked={policy === 'NONE'} onchange={() => (policy = 'NONE')} /> Keep everything</label>
			<label class="check"><input type="radio" name="retention" checked={policy === 'CUSTOM'} onchange={() => (policy = 'CUSTOM')} /> Keep for
				<input type="number" min="1" max={MAX_LIFETIME_VALUE} bind:value={lifeValue} class="num" aria-label="Lifetime" disabled={policy !== 'CUSTOM'} />
				<select bind:value={lifeUnit} aria-label="Lifetime unit" disabled={policy !== 'CUSTOM'}>
					{#each LIFETIME_UNITS as u (u)}<option value={u}>{u.toLowerCase()}s</option>{/each}
				</select>
			</label>
			{#if mayRemove}
				<label class="check warn"><input type="checkbox" bind:checked={acceptRetention} /> This can remove snapshots from the target at the next run, and what is removed is gone. I accept that.</label>
			{/if}
		</fieldset>

		<label class="field">
			<span class="small muted">The target's read-only property</span>
			<select bind:value={readonlyMode} aria-label="Read-only">
				<option value="SET">Set it to on after each run</option>
				<option value="REQUIRE">Require that it is on already</option>
				<option value="IGNORE">Leave it alone</option>
			</select>
		</label>

		{#if t.transport === 'SSH'}
			<div class="row">
				<label class="field"><span class="small muted">Compression</span>
					<select bind:value={compression} aria-label="Compression">
						<option value="">None</option>
						{#each COMPRESSIONS as c (c)}<option value={c}>{c}</option>{/each}
					</select>
				</label>
				<label class="field"><span class="small muted">Speed limit (MiB/s, empty for none)</span><input bind:value={speed} inputmode="decimal" class="num wide" aria-label="Speed limit" /></label>
			</div>
		{/if}
		<div class="row">
			<label class="field"><span class="small muted">Retries before it counts as failed</span><input type="number" min="1" max={MAX_RETRIES} bind:value={retries} class="num" aria-label="Retries" /></label>
		</div>
		<label class="check"><input type="checkbox" bind:checked={holdPending} /> Hold source snapshots that haven't been sent yet, so retention can't delete them if a run fails</label>

		{#if problem && problem !== 'Nothing to change.'}<p class="bad small" role="status">{problem}</p>{/if}
		{#if message}<p class="bad small" role="alert">{message}</p>{/if}
		<div class="buttons">
			<span class="spacer"></span>
			<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
			<button type="submit" disabled={busy || !!problem}>{busy ? 'Saving…' : 'Save'}</button>
		</div>
	</form>
</dialog>

<style>
	dialog {
		width: min(620px, calc(100vw - 2rem));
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
		align-items: center;
	}
	.field {
		display: grid;
		gap: 0.2rem;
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
		width: 9rem;
	}
	.days {
		gap: 0.9rem;
	}
	.cron {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
		gap: 0.5rem 0.8rem;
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
</style>
