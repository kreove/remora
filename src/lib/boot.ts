/**
 * Boot environments (TrueNAS keeps one per update, so a bad update can be undone by booting the old one). Types and the pure rules the page and the
 * server share. Nothing here is secret.
 */
import type { ZfsPool } from './zfs.ts';

export interface BootEnv {
	/** TrueNAS's id: the environment's name. */
	name: string;
	/** The ZFS dataset on the boot pool that holds it. */
	dataset: string | null;
	/** It is the one running now. */
	active: boolean;
	/** It is the one the next boot uses. */
	activated: boolean;
	/** Created, epoch ms. */
	created: number | null;
	usedBytes: number | null;
	/** Protected from TrueNAS's automatic clean-up when an update needs space. */
	keep: boolean;
	/** TrueNAS says it may be chosen for the next boot. */
	canActivate: boolean;
}

export interface BootResponse {
	/** The boot pool's health, space, last scan and disks; null when TrueNAS could not say. */
	pool: ZfsPool | null;
	environments: BootEnv[];
	problems: string[];
	readAt: number;
}

export interface BootNote {
	level: 'warn' | 'info';
	text: string;
}

/** A name TrueNAS can make a ZFS dataset from: starts with a letter or digit, then letters, digits and `_ . : -`. */
export const BOOT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,62}$/;

/** Why a new environment can't have this name; null when it is fine (or still empty). `taken` is compared without regard to case. */
export function cloneNameProblem(name: string, taken: readonly string[]): string | null {
	const n = name.trim();
	if (n === '') return null;
	if (!BOOT_NAME.test(n)) return 'Use letters, digits and _ . : - only, starting with a letter or digit (at most 63 characters).';
	if (taken.some((t) => t.toLowerCase() === n.toLowerCase())) return 'A boot environment with that name exists already.';
	return null;
}

/** What is worth saying about the list as a whole. */
export function bootNotes(envs: readonly BootEnv[]): BootNote[] {
	const notes: BootNote[] = [];
	if (envs.length === 0) return notes;
	const next = envs.find((e) => e.activated);
	const running = envs.find((e) => e.active);
	if (next && running && next.name !== running.name) {
		notes.push({ level: 'warn', text: `The next boot uses ${next.name}, not ${running.name}, which is running now.` });
	}
	if (!next) notes.push({ level: 'warn', text: 'TrueNAS says no boot environment is set for the next boot.' });
	if (envs.length === 1) {
		notes.push({ level: 'info', text: 'There is only one boot environment, so there is nothing to go back to if an update goes wrong. TrueNAS makes a new one with each update.' });
	}
	return notes;
}
