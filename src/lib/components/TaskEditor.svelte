<script lang="ts">
	import { untrack } from 'svelte';
	import type { SnapshotTask } from '#lib/live.ts';
	import {
		choiceFromSchedule,
		DEFAULT_NAMING_SCHEMA,
		describeSchedule,
		LIFETIME_UNITS,
		MAX_LIFETIME_VALUE,
		namingProblem,
		scheduleFromChoice,
		scheduleProblem,
		type SchedulePreset,
		type TaskSchedule
	} from '#lib/snapshots.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		/** The task to change, or null to make a new one. */
		task: SnapshotTask | null;
		/** Names of datasets to pick from when making a task. */
		datasets: string[];
		onclose: () => void;
		/** Called after a change went through, with a sentence for the page. */
		ondone: (message: string) => void;
	}
	let { task, datasets, onclose, ondone }: Props = $props();

	const start = untrack(() => task);
	const editing = start !== null;
	const first = choiceFromSchedule(start?.schedule ?? { minute: '0', hour: '2', dom: '*', month: '*', dow: '*', begin: '00:00', end: '23:59' });

	let dataset = $state(start ? String(start.dataset) : '');
	let recursive = $state(start ? Boolean(start.recursive) : false);
	let exclude = $state(start && Array.isArray(start.exclude) ? start.exclude.join('\n') : '');
	let preset = $state<SchedulePreset>(first.preset);
	let minute = $state(first.minute);
	let hour = $state(first.hour);
	let days = $state<number[]>(first.days);
	let dom = $state(first.dom);
	let custom = $state<TaskSchedule>({ ...first.custom });
	let lifetimeValue = $state(start ? Number(start.lifetime_value) : 2);
	let lifetimeUnit = $state<string>(start ? String(start.lifetime_unit) : 'WEEK');
	let namingSchema = $state(start ? String(start.naming_schema ?? DEFAULT_NAMING_SCHEMA) : DEFAULT_NAMING_SCHEMA);
	let allowEmpty = $state(start ? start.allow_empty !== false : true);
	let enabled = $state(start ? Boolean(start.enabled) : true);

	let busy = $state(false);
	let error = $state<string | null>(null);

	const DAYS: Array<[number, string]> = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']];
	const pad = (n: number) => String(n).padStart(2, '0');

	const schedule = $derived(scheduleFromChoice({ preset, minute, hour, days, dom, custom }));
	const scheduleError = $derived(scheduleProblem(schedule));
	const time = $derived(`${pad(hour)}:${pad(minute)}`);
	const excludeList = $derived(
		exclude
			.split(/[\n,]+/)
			.map((s) => s.trim())
			.filter(Boolean)
	);
	const namingError = $derived(namingProblem(namingSchema.trim()));
	const lifetimeError = $derived(Number.isInteger(lifetimeValue) && lifetimeValue >= 1 && lifetimeValue <= MAX_LIFETIME_VALUE ? null : `A whole number from 1 to ${MAX_LIFETIME_VALUE}.`);
	const datasetError = $derived(editing || dataset.trim() ? null : 'Pick a dataset.');
	const excludeError = $derived(
		excludeList.length && !recursive ? 'Exclusions only apply when the datasets below are included.' : excludeList.find((e) => !e.startsWith(`${dataset.trim()}/`)) ? `Each exclusion is a dataset below ${dataset.trim()}.` : null
	);
	const problem = $derived(datasetError ?? scheduleError ?? lifetimeError ?? namingError ?? excludeError);

	function setTime(value: string) {
		const [h, m] = value.split(':').map(Number);
		if (Number.isInteger(h) && Number.isInteger(m)) {
			hour = h!;
			minute = m!;
		}
	}

	function toggleDay(d: number) {
		days = days.includes(d) ? days.filter((x) => x !== d) : [...days, d];
	}

	/** Everything the form says, in the request's words. The server sends only what differs from the task. */
	function body(): Record<string, unknown> {
		return {
			recursive,
			exclude: recursive ? excludeList : [],
			lifetimeValue,
			lifetimeUnit,
			namingSchema: namingSchema.trim(),
			schedule,
			allowEmpty,
			enabled
		};
	}

	// --- what an edit would do to snapshots that already exist ---
	interface Preview {
		/** Snapshots the task would stop owning, in how many datasets, and the first few names (TrueNAS's answer). */
		snapshots: number;
		datasets: number;
		names: string[];
		/** The new lifetime is shorter than the current one. */
		shortens: boolean;
	}
	let preview = $state<Preview | null>(null);
	let previewError = $state<string | null>(null);
	let previewing = $state(false);
	let keepDates = $state(true);
	let accepted = $state(false);
	let acceptedShortening = $state(false);

	$effect(() => {
		if (!editing || !task || problem) {
			preview = null;
			return;
		}
		const payload = JSON.stringify({ id: Number(task.id), ...body() });
		const timer = setTimeout(async () => {
			previewing = true;
			const r = await postJson<Preview>('/api/snapshots/tasks/preview', JSON.parse(payload));
			previewing = false;
			accepted = false;
			acceptedShortening = false;
			if (r.ok) {
				preview = r.data;
				previewError = null;
			} else {
				preview = null;
				// "Nothing to change" is not an error here
				previewError = /Nothing to change/.test(r.message) ? null : r.message;
			}
		}, 500);
		return () => clearTimeout(timer);
	});

	const affected = $derived(preview?.snapshots ?? 0);
	const shortens = $derived(editing && (preview?.shortens ?? false));
	const needsAccept = $derived(editing && affected > 0 && !keepDates);
	const canSave = $derived(!busy && !problem && (!needsAccept || accepted) && (!shortens || acceptedShortening));

	async function save() {
		busy = true;
		error = null;
		const r = editing
			? await postJson<{ dataset: string }>('/api/snapshots/tasks/update', { id: Number(task!.id), ...body(), fixateRemovalDate: keepDates, acceptRetentionChange: needsAccept && accepted, acceptShortening: shortens && acceptedShortening })
			: await postJson<{ dataset: string }>('/api/snapshots/tasks', { dataset: dataset.trim(), ...body() });
		busy = false;
		if (!r.ok) {
			error = r.message;
			return;
		}
		ondone(editing ? `Saved the snapshot task for ${task!.dataset}.` : `Created a snapshot task for ${r.data.dataset}.`);
	}

</script>

<form class="panel form" onsubmit={(e) => { e.preventDefault(); void save(); }} autocomplete="off">
	<h3>{editing ? `Change the snapshot task for ${task!.dataset}` : 'New periodic snapshot task'}</h3>

	{#if !editing}
		<label class="field">
			<span class="muted small">Dataset</span>
			<input class="mono" bind:value={dataset} list="task-datasets" spellcheck="false" aria-label="Dataset" placeholder="pool/dataset" />
			<datalist id="task-datasets">{#each datasets as d (d)}<option value={d}></option>{/each}</datalist>
		</label>
	{/if}
	<label class="check"><input type="checkbox" bind:checked={recursive} /> Also the datasets below it</label>
	{#if recursive}
		<label class="field">
			<span class="muted small">Leave these out <span class="muted">(one dataset per line, below {dataset.trim() || 'the dataset'})</span></span>
			<textarea class="mono" rows="2" bind:value={exclude} spellcheck="false" aria-label="Datasets to leave out"></textarea>
		</label>
	{/if}

	<fieldset>
		<legend class="small muted">When</legend>
		<div class="row">
			<select bind:value={preset} aria-label="How often">
				<option value="hourly">Every hour</option>
				<option value="daily">Every day</option>
				<option value="weekly">On some days of the week</option>
				<option value="monthly">Once a month</option>
				<option value="custom">Custom (cron)</option>
			</select>
			{#if preset === 'hourly'}
				<label class="inline">at minute <input type="number" min="0" max="59" bind:value={minute} aria-label="Minute" class="num" /></label>
			{:else if preset === 'daily' || preset === 'weekly' || preset === 'monthly'}
				<label class="inline">at <input type="time" value={time} oninput={(e) => setTime(e.currentTarget.value)} aria-label="Time" /></label>
			{/if}
			{#if preset === 'monthly'}
				<label class="inline">on day <input type="number" min="1" max="31" bind:value={dom} aria-label="Day of the month" class="num" /></label>
			{/if}
		</div>
		{#if preset === 'weekly'}
			<div class="row days" role="group" aria-label="Days of the week">
				{#each DAYS as [n, name] (n)}
					<label class="check"><input type="checkbox" checked={days.includes(n)} onchange={() => toggleDay(n)} /> {name}</label>
				{/each}
			</div>
		{/if}
		{#if preset === 'custom'}
			<div class="cron">
				{#each [['minute', 'Minute'], ['hour', 'Hour'], ['dom', 'Day of month'], ['month', 'Month'], ['dow', 'Day of week (1 = Mon)']] as [key, label] (key)}
					<label class="field"><span class="muted small">{label}</span><input class="mono" bind:value={custom[key as 'minute']} spellcheck="false" aria-label={label} /></label>
				{/each}
				<label class="field"><span class="muted small">Only from</span><input type="time" bind:value={custom.begin} aria-label="Window begins" /></label>
				<label class="field"><span class="muted small">until</span><input type="time" bind:value={custom.end} aria-label="Window ends" /></label>
			</div>
		{/if}
		<p class="small {scheduleError ? 'bad' : 'muted'}">{scheduleError ?? `Takes a snapshot ${describeSchedule(schedule)}.`}</p>
	</fieldset>

	<div class="row">
		<label class="inline">Keep each for
			<input type="number" min="1" max={MAX_LIFETIME_VALUE} bind:value={lifetimeValue} aria-label="How long to keep" class="num" />
		</label>
		<select bind:value={lifetimeUnit} aria-label="Unit">
			{#each LIFETIME_UNITS as u (u)}<option value={u}>{u.toLowerCase()}{lifetimeValue === 1 ? '' : 's'}</option>{/each}
		</select>
		{#if lifetimeError}<span class="small bad">{lifetimeError}</span>{/if}
	</div>

	<details open={namingError ? true : undefined}>
		<summary class="small">More</summary>
		<label class="field">
			<span class="muted small">Naming schema <span class="muted">(each snapshot is named from this, e.g. auto-2026-12-06_02-00)</span></span>
			<input class="mono" bind:value={namingSchema} spellcheck="false" aria-label="Naming schema" />
		</label>
		{#if namingError}<p class="small bad">{namingError}</p>{/if}
		{#if editing}<p class="small muted">Snapshots already taken under the old name aren't removed by this task any more if you change it: they stay until deleted by hand.</p>{/if}
		<label class="check"><input type="checkbox" bind:checked={allowEmpty} /> Take a snapshot even when nothing changed</label>
	</details>
	<label class="check"><input type="checkbox" bind:checked={enabled} /> Switched on</label>

	{#if editing}
		<div class="retention" aria-live="polite">
			{#if previewing}
				<span class="muted small">Checking what this would do to the snapshots that exist…</span>
			{:else if previewError}
				<span class="bad small">{previewError}</span>
			{:else if preview}
				{#if shortens}
					<p class="small bad"><strong>A shorter lifetime can delete snapshots that exist now.</strong> The next time the task runs, its snapshots older than the new lifetime may be removed.</p>
					<label class="check bad"><input type="checkbox" bind:checked={acceptedShortening} /> I accept that older snapshots of this task can be deleted</label>
				{/if}
				{#if affected > 0}
					<p class="small"><strong>{affected} existing snapshot{affected === 1 ? '' : 's'}</strong> in {preview.datasets} dataset{preview.datasets === 1 ? '' : 's'} would no longer belong to this task:
						<span class="mono muted">{preview.names.slice(0, 3).join(', ')}{affected > 3 ? ', …' : ''}</span></p>
					<label class="check"><input type="checkbox" bind:checked={keepDates} /> Keep their removal dates, so they are still cleaned up when they expire (recommended)</label>
					{#if needsAccept}
						<label class="check bad"><input type="checkbox" bind:checked={accepted} /> I accept that they stay until someone deletes them by hand</label>
					{/if}
				{:else if !shortens}
					<span class="muted small">No existing snapshot would be affected.</span>
				{/if}
			{/if}
		</div>
	{/if}

	{#if error}<p class="error" role="alert">{error}</p>{/if}
	<div class="buttons">
		<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
		<button type="submit" class="primary" disabled={!canSave} title={problem ?? ''}>{busy ? 'Saving…' : editing ? 'Save' : 'Create task'}</button>
	</div>
</form>

<style>
	.form {
		display: grid;
		gap: 0.7rem;
		padding: 1rem 1.2rem;
		margin-bottom: 1rem;
	}
	h3 {
		margin: 0;
		font-size: 1rem;
	}
	.field {
		display: grid;
		gap: 0.2rem;
	}
	.row {
		display: flex;
		gap: 0.7rem;
		align-items: center;
		flex-wrap: wrap;
	}
	.inline {
		display: inline-flex;
		gap: 0.4rem;
		align-items: center;
	}
	.num {
		width: 5rem;
	}
	.days {
		gap: 0.9rem;
		margin-top: 0.4rem;
	}
	.cron {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
		gap: 0.5rem 0.8rem;
		margin-top: 0.5rem;
	}
	fieldset {
		border: 1px solid var(--border);
		border-radius: 6px;
		margin: 0;
		padding: 0.5rem 0.8rem 0.6rem;
	}
	.check {
		display: flex;
		gap: 0.4rem;
		align-items: center;
		font-size: 0.9rem;
	}
	details {
		display: grid;
		gap: 0.5rem;
	}
	summary {
		cursor: pointer;
		color: var(--muted);
	}
	.retention {
		border: 1px solid var(--border);
		border-radius: 6px;
		background: var(--panel-2);
		padding: 0.6rem 0.8rem;
		display: grid;
		gap: 0.4rem;
	}
	.bad {
		color: var(--bad);
	}
	.small {
		font-size: 0.82rem;
	}
	.buttons {
		display: flex;
		gap: 0.6rem;
		justify-content: flex-end;
	}
	textarea {
		font: inherit;
		resize: vertical;
	}
</style>
