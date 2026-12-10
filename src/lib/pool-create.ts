/**
 * Creating a ZFS pool (user's decisions 2026-12-10: data groups only, only disks TrueNAS reports as unused, no encryption).
 * Pure rules shared by the form and the server: the name, the layout, which disks and what the result would hold.
 * Nothing here talks to TrueNAS.
 */

export type LayoutType = 'STRIPE' | 'MIRROR' | 'RAIDZ1' | 'RAIDZ2' | 'RAIDZ3';

export interface Layout {
	type: LayoutType;
	label: string;
	/** Fewest disks in one group. */
	min: number;
	/** Disks in a group that hold parity or copies instead of data (RAIDZ); a mirror keeps one disk's worth. */
	parity: number;
	/** What the layout survives, in words. */
	survives: string;
}

export const LAYOUTS: readonly Layout[] = [
	{ type: 'MIRROR', label: 'Mirror', min: 2, parity: 0, survives: 'Every disk in a group but one can fail.' },
	{ type: 'RAIDZ1', label: 'RAIDZ1', min: 3, parity: 1, survives: 'One disk per group can fail.' },
	{ type: 'RAIDZ2', label: 'RAIDZ2', min: 4, parity: 2, survives: 'Two disks per group can fail.' },
	{ type: 'RAIDZ3', label: 'RAIDZ3', min: 5, parity: 3, survives: 'Three disks per group can fail.' },
	{ type: 'STRIPE', label: 'Stripe (no redundancy)', min: 1, parity: 0, survives: 'No disk can fail: one failed disk loses the whole pool.' }
];

export function layoutOf(type: string): Layout | null {
	return LAYOUTS.find((l) => l.type === type) ?? null;
}

/** A disk TrueNAS says is free: its name, size and what kind it is. Never a serial number. */
export interface FreeDisk {
	name: string;
	size: number;
	type: string;
	model: string;
	rotationrate: number | null;
}

export const DISK_NAME = /^[A-Za-z0-9_.-]{1,40}$/;

/** A pool: one layout for every group, and the disks of each group. */
export interface PoolDraft {
	name: string;
	type: LayoutType;
	groups: string[][];
}

export interface DraftCheck {
	/** Reasons it can't be created; empty when it can. */
	problems: string[];
	/** Things worth knowing that don't stop it. */
	warnings: string[];
	/** Sum of the disks' sizes. */
	rawBytes: number;
	/** What the groups can hold before ZFS's own overhead, null when the draft has problems. */
	usableBytes: number | null;
}

const RESERVED_EXACT = new Set(['log', 'cache', 'special', 'dedup', 'boot-pool', 'freenas-boot']);
const RESERVED_PREFIX = ['mirror', 'raidz', 'draid', 'spare'];

/** Why a pool name can't be used; null when it can. `taken` are the names of pools that exist (or are exported) on that server. */
export function poolNameProblem(raw: string, taken: readonly string[] = []): string | null {
	const name = raw;
	if (!name) return 'Give the pool a name.';
	if (name.length > 50) return 'The name is at most 50 characters.';
	if (!/^[A-Za-z]/.test(name)) return 'The name starts with a letter.';
	if (!/^[A-Za-z][A-Za-z0-9_.-]*$/.test(name)) return 'Use letters, digits, dash, underscore and dot in the name.';
	const lower = name.toLowerCase();
	if (RESERVED_EXACT.has(lower) || RESERVED_PREFIX.some((p) => lower.startsWith(p)) || /^c[0-9]/.test(lower)) return `${name} is a word ZFS keeps for itself.`;
	if (taken.some((t) => t.toLowerCase() === lower)) return `A pool named ${name} already exists.`;
	return null;
}

const TIB = 1024 ** 4;

/** What one group of disks holds: a mirror one disk (the smallest), RAIDZ the data disks times the smallest, a stripe the sum. */
export function groupUsable(type: LayoutType, sizes: readonly number[]): number {
	if (!sizes.length) return 0;
	const smallest = Math.min(...sizes);
	if (type === 'STRIPE') return sizes.reduce((a, b) => a + b, 0);
	if (type === 'MIRROR') return smallest;
	const parity = layoutOf(type)?.parity ?? 0;
	return Math.max(0, sizes.length - parity) * smallest;
}

export function sizeText(bytes: number): string {
	return bytes >= TIB ? `${(bytes / TIB).toFixed(bytes >= 10 * TIB ? 1 : 2)} TiB` : `${(bytes / 1024 ** 3).toFixed(bytes >= 10 * 1024 ** 3 ? 0 : 1)} GiB`;
}

/**
 * Checks a draft against the disks TrueNAS offers. Everything that could lose data or build something other than what the person meant is
 * a problem; things that are legal but poor are warnings.
 */
export function checkDraft(draft: PoolDraft, free: readonly FreeDisk[], takenNames: readonly string[] = []): DraftCheck {
	const problems: string[] = [];
	const warnings: string[] = [];
	const layout = layoutOf(draft.type);
	const nameProblem = poolNameProblem(draft.name, takenNames);
	if (nameProblem) problems.push(nameProblem);
	if (!layout) problems.push('Pick a layout.');
	if (!draft.groups.length || draft.groups.every((g) => g.length === 0)) problems.push('Pick at least one disk.');

	const byName = new Map(free.map((d) => [d.name, d]));
	const seen = new Set<string>();
	let rawBytes = 0;
	for (const group of draft.groups) {
		for (const name of group) {
			if (seen.has(name)) problems.push(`${name} is picked twice.`);
			seen.add(name);
			const d = byName.get(name);
			if (!d) problems.push(`${name} is not a free disk (TrueNAS does not list it as unused).`);
			else rawBytes += d.size;
		}
	}

	if (layout) {
		if (draft.type === 'STRIPE' && draft.groups.length > 1) problems.push('A stripe is one group of disks.');
		for (const group of draft.groups) {
			if (group.length < layout.min) problems.push(`${layout.label} needs at least ${layout.min} disk${layout.min === 1 ? '' : 's'} in each group (a group has ${group.length}).`);
		}
		const widths = new Set(draft.groups.map((g) => g.length));
		if (widths.size > 1) problems.push('Every group must have the same number of disks.');
	}

	const complete = draft.groups.every((g) => g.every((n) => byName.has(n)));
	if (layout && complete) {
		for (const group of draft.groups) {
			const disks = group.map((n) => byName.get(n)!);
			if (!disks.length) continue;
			const sizes = disks.map((d) => d.size);
			const small = Math.min(...sizes);
			const large = Math.max(...sizes);
			if (draft.type !== 'STRIPE' && large > small * 1.1) warnings.push(`A group mixes disk sizes (${sizeText(small)} to ${sizeText(large)}): only ${sizeText(small)} of each disk is used.`);
			if (new Set(disks.map((d) => d.type)).size > 1) warnings.push('A group mixes disk types (HDD and SSD): it is as slow as its slowest disk.');
			if (draft.type === 'STRIPE') {
				if (disks.length === 1) warnings.push('A single disk with nothing to repair it from: ZFS can report damage but not fix it.');
				else warnings.push('A stripe has no redundancy: if any one of these disks fails, everything in the pool is lost.');
			}
			if (draft.type === 'RAIDZ1' && large >= 8 * 1000 ** 4) warnings.push('RAIDZ1 with disks this large: a rebuild takes long, and a second failure during it loses the pool. RAIDZ2 is safer.');
			if ((draft.type === 'RAIDZ1' || draft.type === 'RAIDZ2' || draft.type === 'RAIDZ3') && disks.length > 12) warnings.push('A very wide RAIDZ group is slow to rebuild: several smaller groups are safer.');
		}
		if (draft.groups.length > 1) warnings.push(`${draft.groups.length} groups: if one whole group is lost, the pool is lost.`);
	}

	const usableBytes = problems.length || !layout ? null : draft.groups.reduce((sum, g) => sum + groupUsable(draft.type, g.map((n) => byName.get(n)!.size)), 0);
	// each line once: the same problem in several groups is one problem (the form lists them, and a repeated line is a repeated list key)
	return { problems: [...new Set(problems)], warnings: [...new Set(warnings)], rawBytes, usableBytes };
}

/** Splits picked disks into groups of `width`, smallest first so each group's disks are as alike as possible. Null when they don't divide evenly. */
export function splitIntoGroups(picked: readonly FreeDisk[], width: number): string[][] | null {
	if (!Number.isInteger(width) || width < 1 || picked.length === 0 || picked.length % width !== 0) return null;
	const sorted = [...picked].sort((a, b) => a.size - b.size || a.name.localeCompare(b.name, undefined, { numeric: true }));
	const groups: string[][] = [];
	for (let i = 0; i < sorted.length; i += width) groups.push(sorted.slice(i, i + width).map((d) => d.name));
	return groups;
}
