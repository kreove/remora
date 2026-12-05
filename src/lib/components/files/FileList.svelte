<script lang="ts">
	import { tick } from 'svelte';
	import { describeType, type FileEntry, type SortKey } from '#lib/files.ts';
	import type { FilesModel } from '#lib/files.svelte.ts';
	import { formatBytes, formatDateTime } from '#lib/format.ts';
	import FileIcon from './FileIcon.svelte';

	interface Props {
		model: FilesModel;
		onopen: (entry: FileEntry) => void;
		oncontext: (e: MouseEvent, name: string | null) => void;
		/** Something was dropped on a folder (or, with the current path, on the list). */
		ondropitems: (e: DragEvent, dest: string) => void;
	}
	let { model, onopen, oncontext, ondropitems }: Props = $props();

	const ROW = 30;
	const OVERSCAN = 8;

	let scrollTop = $state(0);
	let viewport = $state(400);
	let scroller: HTMLDivElement | undefined = $state();
	let dropRow = $state<string | null>(null);
	let renameInput: HTMLInputElement | undefined = $state();

	const rows = $derived(model.view);
	const first = $derived(Math.max(0, Math.floor(scrollTop / ROW) - OVERSCAN));
	const last = $derived(Math.min(rows.length - 1, Math.ceil((scrollTop + viewport) / ROW) + OVERSCAN));
	const visible = $derived(last >= first ? Array.from({ length: last - first + 1 }, (_, i) => first + i) : []);

	const COLUMNS: Array<{ key: SortKey; label: string; right?: boolean }> = [
		{ key: 'name', label: 'Name' },
		{ key: 'modified', label: 'Date modified' },
		{ key: 'type', label: 'Type' },
		{ key: 'size', label: 'Size', right: true }
	];

	function sortBy(key: SortKey) {
		if (model.sortKey === key) model.sortDesc = !model.sortDesc;
		else {
			model.sortKey = key;
			model.sortDesc = false;
		}
	}

	// A new folder or a new search starts at the top.
	$effect(() => {
		void model.path;
		void model.filter;
		if (scroller) scroller.scrollTop = 0;
	});

	// Keep the keyboard's current item on screen.
	$effect(() => {
		const name = model.anchor;
		if (!name || !scroller) return;
		const i = rows.findIndex((e) => e.name === name);
		if (i < 0) return;
		const top = i * ROW;
		if (top < scroller.scrollTop) scroller.scrollTop = top;
		else if (top + ROW > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = top + ROW - scroller.clientHeight;
	});

	// Rename in place: select the name without its extension, as Explorer does.
	$effect(() => {
		if (!model.renaming) return;
		const name = model.renaming;
		void tick().then(() => {
			if (!renameInput) return;
			renameInput.focus();
			const dot = name.lastIndexOf('.');
			renameInput.setSelectionRange(0, dot > 0 ? dot : name.length);
		});
	});

	function rowClick(e: MouseEvent, entry: FileEntry) {
		if (model.renaming === entry.name) return;
		model.select(entry.name, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey });
	}

	function dragStart(e: DragEvent, entry: FileEntry) {
		if (!model.selected.has(entry.name)) model.select(entry.name);
		const paths = [...model.selected].map((n) => model.pathOf(n));
		e.dataTransfer!.setData('application/x-remora-files', JSON.stringify(paths));
		e.dataTransfer!.effectAllowed = 'copyMove';
	}

	function commitRename(e: Event, name: string) {
		const value = (e.currentTarget as HTMLInputElement).value;
		// Blur after Enter or Escape must not commit twice.
		if (model.renaming !== name) return;
		void model.rename(name, value);
	}
</script>

<div class="list" role="grid" aria-label="Files" aria-rowcount={rows.length}>
	<div class="row head" role="row">
		{#each COLUMNS as col (col.key)}
			<button type="button" role="columnheader" class:r={col.right} onclick={() => sortBy(col.key)} aria-sort={model.sortKey === col.key ? (model.sortDesc ? 'descending' : 'ascending') : 'none'}>
				{col.label}{#if model.sortKey === col.key}<span class="arrow">{model.sortDesc ? '▾' : '▴'}</span>{/if}
			</button>
		{/each}
	</div>
	<div
		class="scroller"
		role="presentation"
		bind:this={scroller}
		bind:clientHeight={viewport}
		onscroll={(e) => (scrollTop = e.currentTarget.scrollTop)}
		onkeydown={() => {}}
		onclick={(e) => e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('spacer') ? model.clearSelection() : null}
		oncontextmenu={(e) => {
			if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('spacer')) {
				e.preventDefault();
				model.clearSelection();
				oncontext(e, null);
			}
		}}
		ondragover={(e) => e.preventDefault()}
		ondrop={(e) => ondropitems(e, model.path)}
	>
		<div class="spacer" style:height="{rows.length * ROW}px">
			{#each visible as i (rows[i]!.name)}
				{@const entry = rows[i]!}
				<!-- Keyboard use is handled for the whole page (arrows, Enter, F2, Del, Ctrl+C/X/V). -->
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<div
					class="row item"
					class:selected={model.selected.has(entry.name)}
					class:cut={model.isCut(entry.name)}
					class:drop={dropRow === entry.name}
					role="row"
					tabindex="-1"
					aria-selected={model.selected.has(entry.name)}
					style:transform="translateY({i * ROW}px)"
					draggable={model.renaming !== entry.name}
					onclick={(e) => rowClick(e, entry)}
					ondblclick={() => onopen(entry)}
					oncontextmenu={(e) => {
						e.preventDefault();
						if (!model.selected.has(entry.name)) model.select(entry.name);
						oncontext(e, entry.name);
					}}
					ondragstart={(e) => dragStart(e, entry)}
					ondragover={(e) => {
						if (entry.kind !== 'dir') return;
						e.preventDefault();
						e.stopPropagation();
						dropRow = entry.name;
					}}
					ondragleave={() => (dropRow = null)}
					ondrop={(e) => {
						if (entry.kind !== 'dir') return;
						e.stopPropagation();
						dropRow = null;
						ondropitems(e, model.pathOf(entry.name));
					}}
				>
					<span class="name" title={entry.kind === 'link' ? `${entry.name} → ${entry.target ?? ''}` : entry.name}>
						<FileIcon kind={entry.kind} />
						{#if model.renaming === entry.name}
							<input
								bind:this={renameInput}
								class="rename"
								type="text"
								value={entry.name}
								maxlength="255"
								aria-label="New name"
								spellcheck="false"
								onclick={(e) => e.stopPropagation()}
								ondblclick={(e) => e.stopPropagation()}
								onkeydown={(e) => {
									e.stopPropagation();
									if (e.key === 'Enter') commitRename(e, entry.name);
									else if (e.key === 'Escape') model.renaming = null;
								}}
								onblur={(e) => commitRename(e, entry.name)}
							/>
						{:else}
							<span class="text">{entry.name}</span>
						{/if}
					</span>
					<span class="muted">{formatDateTime(entry.modified)}</span>
					<span class="muted">{describeType(entry)}</span>
					<span class="r num muted">{entry.size === null ? '' : formatBytes(entry.size)}</span>
				</div>
			{/each}
		</div>
		{#if model.loading && rows.length === 0}
			<div class="empty muted">Loading…</div>
		{:else if model.loadError}
			<div class="empty error">{model.loadError}</div>
		{:else if rows.length === 0}
			<div class="empty muted">{model.filter ? `Nothing here matches “${model.filter}”.` : (model.notice ?? 'This folder is empty.')}</div>
		{/if}
	</div>
</div>

<style>
	.list {
		display: flex;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
		height: 100%;
		overflow: hidden;
		container-type: inline-size;
	}
	/* In a narrow pane (with the preview open) only the name and size stay. */
	@container (max-width: 540px) {
		.row {
			grid-template-columns: minmax(120px, 1fr) 80px;
		}
		.row > :nth-child(2),
		.row > :nth-child(3) {
			display: none;
		}
	}
	.row {
		display: grid;
		grid-template-columns: minmax(220px, 1fr) 150px 120px 90px;
		gap: 0.5rem;
		align-items: center;
		padding: 0 0.75rem;
		height: 30px;
		font-size: 0.86rem;
	}
	.head {
		border-bottom: 1px solid var(--border);
		height: 28px;
	}
	.head button {
		all: unset;
		cursor: pointer;
		font-size: 0.78rem;
		color: var(--muted);
		white-space: nowrap;
	}
	.head button:hover {
		color: var(--text);
	}
	.arrow {
		margin-left: 0.3rem;
		font-size: 0.7rem;
	}
	.scroller {
		position: relative;
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overflow-x: hidden;
		outline: none;
	}
	.spacer {
		position: relative;
	}
	.item {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		cursor: default;
		user-select: none;
		border-radius: 4px;
	}
	.item:hover {
		background: var(--panel-2);
	}
	.item.selected {
		background: var(--accent-soft);
	}
	.item.cut {
		opacity: 0.5;
	}
	.item.drop {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
	.name {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-width: 0;
	}
	.text {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.rename {
		flex: 1;
		min-width: 0;
		font: inherit;
		color: inherit;
		background: var(--bg);
		border: 1px solid var(--accent);
		border-radius: 3px;
		padding: 0.1rem 0.3rem;
	}
	.muted {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.r {
		text-align: right;
	}
	.empty {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		padding: 1rem;
		text-align: center;
		pointer-events: none;
	}
	.error {
		color: var(--bad);
	}
</style>
