/**
 * The datasets page as a tree: parents and children from the dataset names, which of them are open, and which rows
 * are visible for a search. Pure, so the page only draws what this returns. A pool is a root; a dataset's parent is the
 * nearest dataset above it that exists in the list (a missing level doesn't break the tree).
 */

export interface TreeNode<T> {
	/** Full name, e.g. "vault/media/movies". */
	name: string;
	/** What is shown in the row: the name below its parent (more than one level when levels in between are missing). */
	label: string;
	/** How many levels the row is indented (parents that exist, not name parts). */
	depth: number;
	parent: string | null;
	children: string[];
	/** Datasets below it, at any depth. */
	descendants: number;
	data: T;
}

export interface Tree<T> {
	nodes: Map<string, TreeNode<T>>;
	/** Pools (no parent), in name order. */
	roots: string[];
}

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Builds the tree from rows that have a `name`. Duplicate names keep the last row. */
export function buildTree<T extends { name: unknown }>(rows: readonly T[]): Tree<T> {
	const data = new Map<string, T>();
	for (const row of rows) data.set(String(row.name), row);
	const names = [...data.keys()].sort(byName);
	const nodes = new Map<string, TreeNode<T>>();
	for (const name of names) {
		let parent: string | null = null;
		for (let cut = name.lastIndexOf('/'); cut > 0; cut = name.lastIndexOf('/', cut - 1)) {
			const candidate = name.slice(0, cut);
			if (data.has(candidate)) {
				parent = candidate;
				break;
			}
		}
		nodes.set(name, { name, label: parent ? name.slice(parent.length + 1) : name, depth: 0, parent, children: [], descendants: 0, data: data.get(name)! });
	}
	const roots: string[] = [];
	for (const name of names) {
		const node = nodes.get(name)!;
		if (node.parent) nodes.get(node.parent)!.children.push(name);
		else roots.push(name);
	}
	// depth and descendant counts, parents before children (names sort that way within a parent) and back up
	const setDepth = (name: string, depth: number): number => {
		const node = nodes.get(name)!;
		node.depth = depth;
		let below = 0;
		for (const child of node.children) below += 1 + setDepth(child, depth + 1);
		node.descendants = below;
		return below;
	};
	for (const root of roots) setDepth(root, 0);
	return { nodes, roots };
}

/** What is open when nothing was chosen yet: the pools, so a pool and the datasets directly in it show. */
export function defaultExpanded<T>(tree: Tree<T>): Set<string> {
	return new Set(tree.roots);
}

/** Every dataset that has children. */
export function allParents<T>(tree: Tree<T>): Set<string> {
	const out = new Set<string>();
	for (const node of tree.nodes.values()) if (node.children.length) out.add(node.name);
	return out;
}

export interface VisibleRow<T> {
	node: TreeNode<T>;
	/** Open (its children are in the list). */
	open: boolean;
	/** True for a row that matches the search; false for an ancestor shown only to reach one. */
	match: boolean;
}

/** The names that match a search (case-insensitive, anywhere in the full name). */
export function matches(name: string, query: string): boolean {
	return name.toLowerCase().includes(query.trim().toLowerCase());
}

/**
 * The rows to draw, top to bottom. With no search: everything under an open dataset. With a search: the matching
 * datasets and the datasets above them, all open, so every match is reached whatever was collapsed.
 */
export function visibleRows<T>(tree: Tree<T>, expanded: ReadonlySet<string>, query = ''): VisibleRow<T>[] {
	const q = query.trim();
	const out: VisibleRow<T>[] = [];
	if (!q) {
		const walk = (name: string) => {
			const node = tree.nodes.get(name)!;
			const open = node.children.length > 0 && expanded.has(name);
			out.push({ node, open, match: true });
			if (open) for (const child of node.children) walk(child);
		};
		for (const root of tree.roots) walk(root);
		return out;
	}
	// A dataset is shown when it or anything below it matches.
	const shown = new Map<string, boolean>();
	const decide = (name: string): boolean => {
		const node = tree.nodes.get(name)!;
		let below = false;
		for (const child of node.children) below = decide(child) || below;
		const self = matches(name, q);
		shown.set(name, self || below);
		return self || below;
	};
	for (const root of tree.roots) decide(root);
	const walk = (name: string) => {
		if (!shown.get(name)) return;
		const node = tree.nodes.get(name)!;
		const kids = node.children.filter((c) => shown.get(c));
		out.push({ node, open: kids.length > 0, match: matches(name, q) });
		for (const child of kids) walk(child);
	};
	for (const root of tree.roots) walk(root);
	return out;
}

/** The expanded set with this dataset opened or closed. */
export function toggled(expanded: ReadonlySet<string>, name: string): Set<string> {
	const next = new Set(expanded);
	if (!next.delete(name)) next.add(name);
	return next;
}

/** Opens the datasets above `name`, so it shows. */
export function revealed<T>(tree: Tree<T>, expanded: ReadonlySet<string>, name: string): Set<string> {
	const next = new Set(expanded);
	for (let p = tree.nodes.get(name)?.parent ?? null; p; p = tree.nodes.get(p)?.parent ?? null) next.add(p);
	return next;
}
