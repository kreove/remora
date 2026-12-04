<script lang="ts">
	import { untrack } from 'svelte';
	import { joinPath, pathParts, type FileListing } from '#lib/files.ts';
	import FileIcon from './FileIcon.svelte';

	interface Props {
		/** The folder shown in the list. */
		current: string;
		rootLabel: string;
		onopen: (path: string) => void;
		ondropitems: (e: DragEvent, dest: string) => void;
		/** Bumped when the folders may have changed. */
		version: number;
	}
	let { current, rootLabel, onopen, ondropitems, version }: Props = $props();

	/** Subfolder names per loaded folder; null while loading or when it could not be read. */
	let kids = $state.raw(new Map<string, string[] | null>());
	let expanded = $state.raw(new Set<string>(['/']));
	let dropTarget = $state<string | null>(null);

	async function load(path: string) {
		try {
			const res = await fetch(`/api/files?path=${encodeURIComponent(path)}`);
			if (!res.ok) throw new Error(String(res.status));
			const listing = (await res.json()) as FileListing;
			const names = listing.entries.filter((e) => e.kind === 'dir').map((e) => e.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
			kids = new Map(kids).set(path, names);
		} catch {
			kids = new Map(kids).set(path, null);
		}
	}

	function ancestors(path: string): string[] {
		const out = ['/'];
		let p = '';
		for (const part of pathParts(path)) out.push((p = `${p}/${part}`));
		return out;
	}

	// Open the way to the current folder.
	$effect(() => {
		const chain = ancestors(current);
		untrack(() => {
			const next = new Set(expanded);
			for (const p of chain.slice(0, -1)) next.add(p);
			expanded = next;
			for (const p of chain.slice(0, -1)) if (!kids.has(p)) void load(p);
		});
	});

	// Folders were made, renamed or deleted: read the open ones again.
	$effect(() => {
		void version;
		untrack(() => {
			for (const p of expanded) void load(p);
		});
	});

	function toggle(path: string) {
		const next = new Set(expanded);
		if (next.has(path)) next.delete(path);
		else {
			next.add(path);
			if (!kids.has(path)) void load(path);
		}
		expanded = next;
	}

	function nodes(path: string, depth: number): Array<{ path: string; name: string; depth: number }> {
		const out: Array<{ path: string; name: string; depth: number }> = [];
		for (const name of kids.get(path) ?? []) {
			const p = joinPath(path, name);
			out.push({ path: p, name, depth });
			if (expanded.has(p)) out.push(...nodes(p, depth + 1));
		}
		return out;
	}

	const rows = $derived([{ path: '/', name: rootLabel, depth: 0 }, ...(expanded.has('/') ? nodes('/', 1) : [])]);
	// A folder that was loaded and has no subfolders has no arrow.
	const hasKids = (p: string) => kids.get(p)?.length !== 0;
</script>

<div class="tree" role="tree" aria-label="Folders">
	{#each rows as n (n.path)}
		<div
			class="node"
			class:current={n.path === current}
			class:drop={dropTarget === n.path}
			role="treeitem"
			tabindex="-1"
			aria-selected={n.path === current}
			aria-expanded={hasKids(n.path) ? expanded.has(n.path) : undefined}
			style:padding-left="{6 + n.depth * 14}px"
			ondragover={(e) => (e.preventDefault(), (dropTarget = n.path))}
			ondragleave={() => (dropTarget = null)}
			ondrop={(e) => ((dropTarget = null), ondropitems(e, n.path))}
		>
			<button type="button" class="arrow" tabindex="-1" aria-label={expanded.has(n.path) ? 'Collapse' : 'Expand'} class:hidden={!hasKids(n.path)} onclick={() => toggle(n.path)}>
				{expanded.has(n.path) ? '▾' : '▸'}
			</button>
			<button type="button" class="label" onclick={() => onopen(n.path)} title={n.path}>
				<FileIcon kind={n.path === '/' ? 'drive' : 'dir'} size={16} />
				<span>{n.name}</span>
			</button>
		</div>
	{/each}
</div>

<style>
	.tree {
		display: grid;
		align-content: start;
		font-size: 0.86rem;
	}
	.node {
		display: flex;
		align-items: center;
		border-radius: 5px;
		min-width: max-content;
	}
	.node:hover {
		background: var(--panel-2);
	}
	.node.current {
		background: var(--accent-soft);
	}
	.node.drop {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
	button {
		all: unset;
		cursor: pointer;
	}
	.arrow {
		width: 16px;
		text-align: center;
		color: var(--muted);
		font-size: 0.75rem;
	}
	.arrow.hidden {
		visibility: hidden;
	}
	.label {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0.22rem 0.5rem 0.22rem 0.1rem;
		white-space: nowrap;
	}
	.current .label {
		font-weight: 600;
	}
</style>
