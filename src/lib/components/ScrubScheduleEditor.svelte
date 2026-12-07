<script lang="ts">
	import { untrack } from 'svelte';
	import { choiceFromSchedule, describeSchedule, scheduleFromChoice, type SchedulePreset } from '#lib/snapshots.ts';
	import { DEFAULT_SCRUB_CRON, DEFAULT_SCRUB_THRESHOLD, MAX_SCRUB_DESCRIPTION, MAX_SCRUB_THRESHOLD, scrubCronProblem, scrubThresholdProblem, type ScrubCron, type ZfsPool } from '#lib/zfs.ts';
	import { postJson } from '#lib/write.ts';

	interface Props {
		pool: ZfsPool;
		onclose: () => void;
		/** Called after the change went through, with a sentence for the page. */
		ondone: (message: string) => void;
	}
	let { pool, onclose, ondone }: Props = $props();

	const current = untrack(() => pool.scrub);
	const creating = current === null || current.id === null;
	const first = choiceFromSchedule(current?.cron ?? DEFAULT_SCRUB_CRON);
	// A scrub is never "every hour": an hourly schedule is shown as custom cron fields.
	const startPreset: SchedulePreset = first.preset === 'hourly' ? 'custom' : first.preset;

	let preset = $state<SchedulePreset>(startPreset);
	let minute = $state(first.minute);
	let hour = $state(first.hour);
	let days = $state<number[]>(first.days);
	let dom = $state(first.dom);
	let custom = $state<ScrubCron>({ minute: first.custom.minute, hour: first.custom.hour, dom: first.custom.dom, month: first.custom.month, dow: first.custom.dow });
	let threshold = $state(current?.thresholdDays ?? DEFAULT_SCRUB_THRESHOLD);
	let description = $state(current?.description ?? '');
	let enabled = $state(current ? current.enabled : true);

	let busy = $state(false);
	let error = $state<string | null>(null);

	const DAYS: Array<[number, string]> = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']];
	const pad = (n: number) => String(n).padStart(2, '0');

	const full = $derived(scheduleFromChoice({ preset, minute, hour, days, dom, custom: { ...custom, begin: '00:00', end: '23:59' } }));
	const cron = $derived<ScrubCron>({ minute: full.minute, hour: full.hour, dom: full.dom, month: full.month, dow: full.dow });
	const scheduleError = $derived(scrubCronProblem(cron));
	const thresholdError = $derived(scrubThresholdProblem(threshold));
	const descriptionError = $derived(description.length > MAX_SCRUB_DESCRIPTION ? `At most ${MAX_SCRUB_DESCRIPTION} characters.` : null);
	const daysError = $derived(preset === 'weekly' && days.length === 0 ? 'Pick at least one day.' : null);
	const problem = $derived(scheduleError ?? daysError ?? thresholdError ?? descriptionError);
	const time = $derived(`${pad(hour)}:${pad(minute)}`);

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

	async function save(): Promise<void> {
		if (problem) return;
		busy = true;
		error = null;
		const r = await postJson<{ changed?: string[] }>('/api/zfs/scrub-schedule', { pool: pool.name, schedule: cron, threshold, description: description.trim(), enabled });
		busy = false;
		if (r.ok) ondone(creating ? `Scrub schedule for ${pool.name} created.` : `Scrub schedule for ${pool.name} saved.`);
		else error = r.message;
	}
</script>

<form class="panel editor" onsubmit={(e) => (e.preventDefault(), void save())} aria-label="Scrub schedule for {pool.name}">
	<h4>{creating ? `Schedule scrubs for ${pool.name}` : `Scrub schedule for ${pool.name}`}</h4>

	<fieldset>
		<legend class="small muted">When</legend>
		<div class="row">
			<select bind:value={preset} aria-label="How often">
				<option value="daily">Every day</option>
				<option value="weekly">On some days of the week</option>
				<option value="monthly">Once a month</option>
				<option value="custom">Custom (cron)</option>
			</select>
			{#if preset === 'daily' || preset === 'weekly' || preset === 'monthly'}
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
					<label class="field"><span class="muted small">{label}</span><input class="mono" bind:value={custom[key as keyof ScrubCron]} spellcheck="false" aria-label={label} /></label>
				{/each}
			</div>
		{/if}
		<p class="small {scheduleError || daysError ? 'bad' : 'muted'}">{scheduleError ?? daysError ?? `TrueNAS checks ${describeSchedule({ ...cron, begin: '00:00', end: '23:59' })}.`}</p>
	</fieldset>

	<label class="inline">Wait at least
		<input type="number" min="1" max={MAX_SCRUB_THRESHOLD} bind:value={threshold} class="num" aria-label="Days between scrubs" />
		days after a scrub before starting the next
	</label>
	<p class="small {thresholdError ? 'bad' : 'muted'}">{thresholdError ?? 'A schedule that fires often is harmless: a scrub still only starts once these days have passed since the last one. TrueNAS uses 35 by default.'}</p>

	<label class="field">
		<span class="muted small">Description <span class="muted">(optional)</span></span>
		<input bind:value={description} maxlength={MAX_SCRUB_DESCRIPTION} aria-label="Description" />
	</label>

	<label class="check"><input type="checkbox" bind:checked={enabled} /> <span>Switched on</span></label>
	{#if !enabled}<p class="small muted">While it is off, TrueNAS never starts a scrub of {pool.name} by itself (you can still start one here).</p>{/if}

	{#if error}<p class="bad small" role="alert">{error}</p>{/if}
	<div class="buttons">
		<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
		<button type="submit" disabled={busy || !!problem}>{busy ? 'Saving…' : creating ? 'Create schedule' : 'Save'}</button>
	</div>
</form>

<style>
	.editor {
		display: grid;
		gap: 0.7rem;
		margin-top: 0.6rem;
	}
	h4 {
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
		flex-wrap: wrap;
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
	.bad {
		color: var(--bad);
	}
	.small {
		font-size: 0.82rem;
	}
	p {
		margin: 0;
	}
	.buttons {
		display: flex;
		gap: 0.6rem;
		justify-content: flex-end;
	}
</style>
