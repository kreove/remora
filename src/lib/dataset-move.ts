/**
 * Renaming or moving a dataset, and promoting a clone: the rules that need no TrueNAS, shared by the form and the server (which checks again).
 *
 * A rename changes the dataset's name inside its pool; a move is the same call with another parent (ZFS has one operation for both). Either way
 * the mountpoint changes with the name, so anything that reaches the dataset by name or path (a share, an app's mount, a snapshot task, an iSCSI
 * file extent, a bucket) would stop working. TrueNAS checks none of that, so Remora does, and refuses while anything uses the dataset.
 */
import { isDatasetComponent, isProtectedDataset } from './datasets.ts';

/** Why `to` is not a name this dataset can take (null: the name is fine as far as the name alone says). */
export function renameNameProblem(from: string, to: string): string | null {
	const target = to.trim();
	if (!target) return 'Give the new name.';
	if (target === from) return 'That is the name it has already.';
	const parts = target.split('/');
	if (parts.length < 2) return 'Give the whole name, starting with the pool and at least one more part, like tank/projects/new-name.';
	if (parts[0] !== from.split('/')[0]) return `A dataset stays in its pool (${from.split('/')[0]}).`;
	if (parts.slice(1).some((p) => !isDatasetComponent(p))) return 'Each part of a name uses letters, digits and _ . : - only (no spaces), and starts with a letter or digit.';
	if (isProtectedDataset(target)) return 'Remora leaves system datasets alone.';
	if (target.startsWith(`${from}/`)) return 'A dataset can not be moved below itself.';
	return null;
}

/** The dataset a new name would sit in: `tank/a/b` goes in `tank/a`, `tank/b` in the pool `tank`. */
export function parentName(name: string): string {
	const i = name.lastIndexOf('/');
	return i < 0 ? name : name.slice(0, i);
}

/** In words, what the new name does: "rename" (same parent) or "move" (another parent, maybe renamed too). */
export function moveKind(from: string, to: string): 'rename' | 'move' {
	return parentName(from) === parentName(to) ? 'rename' : 'move';
}

/** `tank/a/x` is `tank/a/x` itself or something below it. */
export function isAtOrBelow(name: string, root: string): boolean {
	return name === root || name.startsWith(`${root}/`);
}

/** The dataset a clone came from: `tank/a@snap` → `tank/a`. */
export function originDataset(origin: string): string {
	return origin.split('@')[0] ?? origin;
}
