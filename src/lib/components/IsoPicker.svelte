<script lang="ts">
	/**
	 * The CD-ROM image field of the VM dialogs: a list of the .iso files in the ISO folder chosen on the Virtual machines page, with "A different path…"
	 * for any other image under /mnt. With no folder chosen (or nothing in it) it is just the path box.
	 */
	import { formatBytes } from '#lib/format.ts';
	import { isoPathProblem } from '#lib/vm-create.ts';
	import type { IsoList } from '#lib/iso-folder.ts';

	interface Props {
		path: string;
	}
	let { path = $bindable() }: Props = $props();

	let list = $state<IsoList | null>(null);
	let other = $state(false);

	$effect(() => {
		void fetch('/api/vms/isos')
			.then((r) => (r.ok ? r.json() : null))
			.then((d: IsoList | null) => {
				list = d;
			})
			.catch(() => {});
	});

	const known = $derived(list?.isos.some((i) => i.path === path.trim()) ?? false);
	const showText = $derived(!list?.isos.length || other || (path.trim() !== '' && !known));
	const label = (i: IsoList['isos'][number]): string => `${i.folder ? `${i.folder}/` : ''}${i.name}${i.size !== null ? ` (${formatBytes(i.size)})` : ''}`;
</script>

{#if list?.isos.length}
	<label>
		Installation image
		<select
			value={showText ? (known ? path.trim() : '__other') : path.trim()}
			onchange={(e) => {
				const v = e.currentTarget.value;
				if (v === '__other') {
					other = true;
					path = '';
				} else {
					other = false;
					path = v;
				}
			}}
		>
			<option value="" disabled selected={!path.trim() && !other}>Pick an image from {list.folder}…</option>
			{#each list.isos as i (i.path)}<option value={i.path}>{label(i)}</option>{/each}
			<option value="__other">A different path…</option>
		</select>
	</label>
	{#if list.truncated}<p class="muted small">Only the first {list.isos.length} images are listed.</p>{/if}
{/if}
{#if showText}
	<label>
		Path of the .iso file
		<input type="text" bind:value={path} placeholder="/mnt/pool/iso/debian.iso" autocomplete="off" spellcheck="false" />
	</label>
	{#if !list?.isos.length}
		<p class="muted small">{list?.problem ?? (list?.configured === false ? '' : list?.folder ? `No .iso files found in ${list.folder}.` : 'Choose an ISO folder (button on the Virtual machines page) to pick images from a list.')}</p>
	{/if}
{/if}
{#if path.trim() && isoPathProblem(path.trim())}<p class="muted small">{isoPathProblem(path.trim())}</p>{/if}
