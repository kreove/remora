<script lang="ts">
	import { lunIdProblem, type IscsiResponse, type IscsiTarget } from '#lib/iscsi.ts';
	import { postJson } from '#lib/write.ts';
	import Frame from './Frame.svelte';

	interface Props {
		iscsi: IscsiResponse;
		target: IscsiTarget;
		onclose: () => void;
		ondone: (message: string) => void;
	}
	let { iscsi, target, onclose, ondone }: Props = $props();

	const candidates = $derived(iscsi.extents.filter((e) => !e.usedBy.length && !e.locked));
	let extent = $state<number | null>(null);
	let lun = $state('');
	let busy = $state(false);
	let error = $state<string | null>(null);

	const lunNumber = $derived(lun.trim() === '' ? null : Number(lun));
	const problem = $derived(
		extent === null
			? candidates.length
				? 'Pick an extent.'
				: 'There is no extent that is free: make one first (an extent is offered by one target only).'
			: lunNumber === null
				? null
				: (lunIdProblem(lunNumber) ?? (target.luns.some((l) => l.lunid === lunNumber) ? `${target.name} already has a LUN ${lunNumber}.` : null))
	);

	async function save(): Promise<void> {
		if (problem || extent === null) return;
		busy = true;
		error = null;
		const r = await postJson('/api/iscsi', { action: 'lun-add', target: target.id, extent, ...(lunNumber !== null ? { lunid: lunNumber } : {}) });
		busy = false;
		if (r.ok) ondone(`Extent added to ${target.name}.`);
		else error = r.message;
	}
</script>

<Frame title={`Add a LUN to ${target.name}`} submit="Add LUN" {busy} {error} {problem} onsubmit={save} {onclose}>
	<label class="field">
		<span class="muted small">Extent</span>
		<select bind:value={extent} aria-label="Extent">
			<option value={null}>Pick one…</option>
			{#each candidates as e (e.id)}<option value={e.id}>{e.name} · {e.backing}{e.enabled ? '' : ' (off)'}</option>{/each}
		</select>
	</label>
	<label class="field">
		<span class="muted small">LUN number <span class="muted">(optional: TrueNAS picks the next free one)</span></span>
		<input bind:value={lun} inputmode="numeric" class="mono" aria-label="LUN number" />
	</label>
	<p class="hint">A connected client sees a new LUN after it rescans. Nothing already connected is changed.</p>
</Frame>
