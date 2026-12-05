import { describe, expect, it } from 'vitest';
import { allParents, buildTree, defaultExpanded, matches, revealed, toggled, visibleRows } from './dataset-tree.ts';

const rows = [
	'vault',
	'vault/media',
	'vault/media/movies',
	'vault/media/shows',
	'vault/object-storage',
	'vault/object-storage/minio',
	'minivault',
	'minivault/backups',
	'minivault/backups/kubernetes',
	'minivault/backups-old', // sorts between backups and backups/kubernetes by plain string order, but is a sibling
	'minivault/container-data',
	'minivault/container-data/a/b/c' // levels a and a/b are missing
].map((name) => ({ name }));

const tree = buildTree(rows);
const names = (rs: ReturnType<typeof visibleRows>) => rs.map((r) => r.node.name);

describe('buildTree', () => {
	it('makes pools the roots, in name order, and children of their nearest existing parent', () => {
		expect(tree.roots).toEqual(['minivault', 'vault']);
		expect(tree.nodes.get('vault')!.children).toEqual(['vault/media', 'vault/object-storage']);
		expect(tree.nodes.get('minivault/backups')!.children).toEqual(['minivault/backups/kubernetes']);
		expect(tree.nodes.get('minivault')!.children).toEqual(['minivault/backups', 'minivault/backups-old', 'minivault/container-data']);
	});
	it('keeps a dataset under its parent even where plain name order separates them', () => {
		expect(tree.nodes.get('minivault/backups/kubernetes')!.parent).toBe('minivault/backups');
		expect(tree.nodes.get('minivault/backups-old')!.parent).toBe('minivault');
	});
	it('counts levels and datasets below, and labels a dataset below a missing level with the rest of its name', () => {
		expect(tree.nodes.get('vault')!.depth).toBe(0);
		expect(tree.nodes.get('vault/media/movies')!.depth).toBe(2);
		expect(tree.nodes.get('vault')!.descendants).toBe(5);
		expect(tree.nodes.get('vault/media')!.descendants).toBe(2);
		expect(tree.nodes.get('vault/media/movies')!.descendants).toBe(0);
		const deep = tree.nodes.get('minivault/container-data/a/b/c')!;
		expect(deep.parent).toBe('minivault/container-data');
		expect(deep.label).toBe('a/b/c');
		expect(deep.depth).toBe(2);
		expect(tree.nodes.get('vault/media')!.label).toBe('media');
		expect(tree.nodes.get('vault')!.label).toBe('vault');
	});
	it('copes with nothing, and with duplicates', () => {
		expect(buildTree([]).roots).toEqual([]);
		expect(buildTree([{ name: 'a' }, { name: 'a' }]).roots).toEqual(['a']);
	});
});

describe('visibleRows without a search', () => {
	it('shows the pools only when nothing is open', () => {
		expect(names(visibleRows(tree, new Set()))).toEqual(['minivault', 'vault']);
	});
	it('shows what is under the open datasets, in tree order', () => {
		const open = new Set(['vault', 'vault/media', 'minivault', 'minivault/backups']);
		expect(names(visibleRows(tree, open))).toEqual([
			'minivault',
			'minivault/backups',
			'minivault/backups/kubernetes',
			'minivault/backups-old',
			'minivault/container-data',
			'vault',
			'vault/media',
			'vault/media/movies',
			'vault/media/shows',
			'vault/object-storage'
		]);
	});
	it('ignores "open" on a dataset with no children, and flags open rows', () => {
		const r = visibleRows(tree, new Set(['vault', 'vault/media/movies']));
		expect(r.find((x) => x.node.name === 'vault')!.open).toBe(true);
		expect(r.some((x) => x.node.name === 'vault/media/movies')).toBe(false);
		expect(visibleRows(tree, new Set(['vault/media/movies'])).find((x) => x.node.name === 'vault')!.open).toBe(false);
	});
	it('the default is the pools open', () => {
		expect(names(visibleRows(tree, defaultExpanded(tree)))).toEqual(['minivault', 'minivault/backups', 'minivault/backups-old', 'minivault/container-data', 'vault', 'vault/media', 'vault/object-storage']);
	});
});

describe('visibleRows with a search', () => {
	it('shows matches with the datasets above them, open, whatever was closed', () => {
		const r = visibleRows(tree, new Set(), 'MOVIES');
		expect(names(r)).toEqual(['vault', 'vault/media', 'vault/media/movies']);
		expect(r.map((x) => x.match)).toEqual([false, false, true]);
		expect(r.every((x) => x.open || x.node.name === 'vault/media/movies')).toBe(true);
	});
	it('matches anywhere in the full name, so a parent match brings its children too only if they match', () => {
		expect(names(visibleRows(tree, new Set(), 'media'))).toEqual(['vault', 'vault/media', 'vault/media/movies', 'vault/media/shows']);
		expect(names(visibleRows(tree, new Set(), 'kube'))).toEqual(['minivault', 'minivault/backups', 'minivault/backups/kubernetes']);
	});
	it('is empty when nothing matches, and ignores blank searches', () => {
		expect(visibleRows(tree, new Set(), 'zzz')).toEqual([]);
		expect(names(visibleRows(tree, new Set(), '   '))).toEqual(['minivault', 'vault']);
	});
	it('matches', () => {
		expect(matches('Vault/Media', ' media ')).toBe(true);
		expect(matches('vault', 'media')).toBe(false);
	});
});

describe('open and close helpers', () => {
	it('toggles one dataset without touching the set it was given', () => {
		const start = new Set(['vault']);
		const a = toggled(start, 'vault/media');
		expect([...a].sort()).toEqual(['vault', 'vault/media']);
		expect([...toggled(a, 'vault')].sort()).toEqual(['vault/media']);
		expect([...start]).toEqual(['vault']);
	});
	it('opens everything above a dataset', () => {
		expect([...revealed(tree, new Set(), 'vault/media/movies')].sort()).toEqual(['vault', 'vault/media']);
		expect([...revealed(tree, new Set(['x']), 'vault')].sort()).toEqual(['x']);
	});
	it('lists the datasets that have children', () => {
		expect([...allParents(tree)].sort()).toEqual(['minivault', 'minivault/backups', 'minivault/container-data', 'vault', 'vault/media', 'vault/object-storage']);
	});
});
