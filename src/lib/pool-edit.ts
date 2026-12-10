/**
 * Changing an existing ZFS pool (user's OK 2026-12-10): add a disk group, add or remove a log, cache or spare disk, replace a disk, take a
 * disk offline or online, attach a disk to a mirror or detach one, and switch automatic TRIM. Never export, destroy, rename, expand,
 * remove a data group, or touch special and dedup groups.
 *
 * Pure rules shared by the form (which only offers what can work) and the server (which decides). They work on a pool as the ZFS page reads
 * it (`ZfsPool`: the vdev tree with each guid and disk name) and on the free disks TrueNAS lists (`FreeDisk`). Nothing here talks to TrueNAS.
 */
import { checkDraft, DISK_NAME, sizeText, type FreeDisk, type LayoutType } from './pool-create.ts';
import { redundancy, type VdevRole, type ZfsPool, type ZfsVdev } from './zfs.ts';

export type EditAction = 'add-data' | 'add-log' | 'add-cache' | 'add-spare' | 'remove' | 'replace' | 'offline' | 'online' | 'attach' | 'detach' | 'autotrim';

export const EDIT_ACTIONS: readonly EditAction[] = ['add-data', 'add-log', 'add-cache', 'add-spare', 'remove', 'replace', 'offline', 'online', 'attach', 'detach', 'autotrim'];

/** What the person asked for. Which fields apply depends on the action; the server rejects any other. */
export interface PoolEditInput {
	pool: string;
	action: EditAction;
	/** The vdev (disk or top-level group) the action is about: remove, replace, offline, online, attach, detach. */
	guid?: string;
	/** The free disk to use: replace, attach. */
	disk?: string;
	/** Free disks: add-log (one = a single device, more = one mirror), add-cache, add-spare. */
	disks?: string[];
	/** Free disks in new data groups: add-data. */
	groups?: string[][];
	/** autotrim. */
	enable?: boolean;
	/** The pool's name, typed again (the actions that erase a disk or can't be taken back). */
	confirm: string;
	/** Ticked when the result has no redundancy (a stripe group, or a mirror left with one disk). */
	acceptNoRedundancy: boolean;
}

/** Actions that erase a free disk or can't be undone: the caller types the pool's name. */
export const NEEDS_TYPED_NAME: ReadonlySet<EditAction> = new Set<EditAction>(['add-data', 'add-log', 'add-cache', 'add-spare', 'replace', 'attach', 'detach']);

export type EditablePool = Pick<ZfsPool, 'name' | 'status' | 'scan' | 'autotrim' | 'expanding' | 'groups'>;

export interface Found {
	vdev: ZfsVdev;
	role: VdevRole;
	/** The vdev this one sits in; null for a top-level vdev. */
	parent: ZfsVdev | null;
}

export function findVdev(pool: Pick<EditablePool, 'groups'>, guid: string): Found | null {
	const walk = (v: ZfsVdev, role: VdevRole, parent: ZfsVdev | null): Found | null => {
		if (v.guid && v.guid === guid) return { vdev: v, role, parent };
		for (const c of v.children) {
			const f = walk(c, role, v);
			if (f) return f;
		}
		return null;
	};
	for (const g of pool.groups) for (const v of g.vdevs) {
		const f = walk(v, g.role, null);
		if (f) return f;
	}
	return null;
}

/** A disk's name for messages and the audit line: the kernel name, else the device, else what TrueNAS calls it. Never a serial number. */
export function vdevLabel(v: ZfsVdev): string {
	if (v.children.length) return v.children.map(vdevLabel).join('+');
	return v.disk?.name ?? v.device ?? v.name;
}

/** The layout every data group of the pool has (a single-disk group counts as a stripe); null when they differ or are not a layout Remora adds. */
export function dataLayout(pool: Pick<EditablePool, 'groups'>): LayoutType | null {
	const data = pool.groups.find((g) => g.role === 'data')?.vdevs ?? [];
	if (!data.length) return null;
	const types = new Set(data.map((v) => (v.type === 'DISK' || v.type === 'STRIPE' ? 'STRIPE' : v.type)));
	if (types.size !== 1) return null;
	const [only] = [...types] as string[];
	return only === 'STRIPE' || only === 'MIRROR' || only === 'RAIDZ1' || only === 'RAIDZ2' || only === 'RAIDZ3' ? (only as LayoutType) : null;
}

function resilvering(pool: Pick<EditablePool, 'scan'>): boolean {
	return pool.scan?.kind === 'RESILVER' && pool.scan.state === 'SCANNING';
}

function isLeaf(v: ZfsVdev): boolean {
	return v.children.length === 0;
}

/** What can be done to this vdev, going by the pool's layout alone (the form shows these buttons; the server checks again, with the real disks). */
export function vdevActions(pool: EditablePool, vdev: ZfsVdev): EditAction[] {
	if (!vdev.guid || !['ONLINE', 'DEGRADED'].includes(pool.status) || pool.expanding) return [];
	// a stand-in free disk as large as can be: only structural problems count, not which disks happen to be free
	const standIn: FreeDisk[] = [{ name: 'probe', size: Number.MAX_SAFE_INTEGER, type: 'SSD', model: '', rotationrate: null }];
	return (['replace', 'offline', 'online', 'attach', 'detach', 'remove'] as const).filter(
		(action) => checkEdit({ pool: pool.name, action, guid: vdev.guid, disk: 'probe', confirm: '', acceptNoRedundancy: false }, pool, standIn).problems.length === 0
	);
}

export interface EditCheck {
	/** Reasons it can't be done; empty when it can. */
	problems: string[];
	/** Things worth knowing that don't stop it. */
	warnings: string[];
}

function checkNewDisks(names: readonly string[], free: readonly FreeDisk[], problems: string[]): FreeDisk[] {
	const byName = new Map(free.map((d) => [d.name, d]));
	const seen = new Set<string>();
	const out: FreeDisk[] = [];
	for (const n of names) {
		if (!DISK_NAME.test(n)) {
			problems.push(`${n} is not a disk name.`);
			continue;
		}
		if (seen.has(n)) problems.push(`${n} is picked twice.`);
		seen.add(n);
		const d = byName.get(n);
		if (!d) problems.push(`${n} is not a free disk (TrueNAS does not list it as unused).`);
		else out.push(d);
	}
	return out;
}

function smallestDisk(v: ZfsVdev): number | null {
	const sizes = (v.children.length ? v.children : [v]).map((c) => c.disk?.size ?? null).filter((s): s is number => typeof s === 'number' && s > 0);
	return sizes.length ? Math.min(...sizes) : null;
}

/**
 * Checks a change against the pool as it is right now and the free disks. Anything that could lose data, or do something other than what
 * the person meant, is a problem; legal but poor choices are warnings.
 */
export function checkEdit(input: PoolEditInput, pool: EditablePool, free: readonly FreeDisk[]): EditCheck {
	const problems: string[] = [];
	const warnings: string[] = [];
	const done = (): EditCheck => ({ problems: [...new Set(problems)], warnings: [...new Set(warnings)] });
	const a = input.action;

	if (!EDIT_ACTIONS.includes(a)) {
		problems.push('Pick what to do.');
		return done();
	}
	if (pool.expanding) problems.push('The pool is being expanded: wait for that to finish.');

	if (a === 'autotrim') {
		if (typeof input.enable !== 'boolean') problems.push('Say whether automatic TRIM should be on or off.');
		else if (pool.autotrim.toLowerCase() === (input.enable ? 'on' : 'off')) problems.push(`Automatic TRIM is already ${input.enable ? 'on' : 'off'}.`);
		else if (input.enable) warnings.push('TRIM tells SSDs which blocks are free. It helps SSDs, does nothing for hard disks and can add some load on a busy pool.');
		return done();
	}

	if (a !== 'online' && !['ONLINE', 'DEGRADED'].includes(pool.status)) problems.push(`The pool is ${pool.status}: repair it before changing its layout.`);
	if (a === 'online' && pool.status === 'UNAVAIL') problems.push('The pool is unavailable.');

	switch (a) {
		case 'add-data': {
			const layout = dataLayout(pool);
			if (!layout) {
				problems.push('Remora adds groups only to pools whose data groups are all the same mirror, RAIDZ or stripe layout.');
				break;
			}
			if (pool.status !== 'ONLINE') problems.push('Add a group only to a healthy pool (ONLINE).');
			const groups = input.groups ?? [];
			const draft = checkDraft({ name: pool.name, type: layout, groups }, free, []);
			problems.push(...draft.problems.filter((p) => !/pool named|word ZFS keeps|Give the pool a name/.test(p)));
			warnings.push(...draft.warnings);
			const existing = pool.groups.find((g) => g.role === 'data')?.vdevs ?? [];
			const width = existing[0] ? Math.max(1, existing[0].children.length) : null;
			if (width !== null && groups[0] && groups[0].length !== width && layout !== 'STRIPE') warnings.push(`The pool's groups have ${width} disks; the new group has ${groups[0].length}. That works, but the groups will perform and fill unevenly.`);
			const oldSize = smallestDisk(existing[0] ?? ({ children: [], disk: null } as unknown as ZfsVdev));
			const byName = new Map(free.map((d) => [d.name, d]));
			const newSizes = groups.flat().map((n) => byName.get(n)?.size).filter((s): s is number => typeof s === 'number');
			if (oldSize && newSizes.length && Math.min(...newSizes) < oldSize * 0.9) warnings.push(`The new disks are smaller than the disks already in the pool (${sizeText(Math.min(...newSizes))} against ${sizeText(oldSize)}).`);
			warnings.push('A data group can not be removed from the pool again. If it fails, the whole pool is lost.');
			break;
		}
		case 'add-log':
		case 'add-cache':
		case 'add-spare': {
			const disks = input.disks ?? [];
			if (!disks.length) problems.push('Pick at least one disk.');
			const picked = checkNewDisks(disks, free, problems);
			if (a === 'add-log' && pool.groups.some((g) => g.role === 'log')) problems.push('The pool already has a log device: remove it first, or change it in TrueNAS.');
			if (a === 'add-log' && disks.length === 1) warnings.push('A single log disk: if it fails together with a power cut, the last few seconds of synchronous writes are lost. Two disks (a mirror) is safer.');
			if (picked.some((d) => d.type !== 'SSD')) warnings.push(a === 'add-spare' ? 'A spare should be at least as large as the disks it may replace.' : 'A log or cache on a hard disk rarely helps: use SSDs.');
			if (a === 'add-spare' && picked.length) {
				const biggest = Math.max(0, ...(pool.groups.find((g) => g.role === 'data')?.vdevs ?? []).flatMap((v) => (v.children.length ? v.children : [v]).map((c) => c.disk?.size ?? 0)));
				if (biggest && picked.some((d) => d.size < biggest)) warnings.push('A spare smaller than the pool\'s disks can not take over for a bigger one.');
			}
			break;
		}
		case 'remove': {
			const f = input.guid ? findVdev(pool, input.guid) : null;
			if (!f || f.parent) problems.push('Pick a log, cache or spare device to remove.');
			else if (!['log', 'cache', 'spare'].includes(f.role)) problems.push('Remora removes only log, cache and spare devices, never a data group.');
			else if (f.role === 'spare' && f.vdev.status === 'INUSE') problems.push('This spare is taking over for a failed disk right now.');
			break;
		}
		case 'replace': {
			const f = input.guid ? findVdev(pool, input.guid) : null;
			if (!f) {
				problems.push('Pick the disk to replace.');
				break;
			}
			if (!isLeaf(f.vdev)) problems.push('Pick a single disk, not a group.');
			if (f.role === 'spare') problems.push('A spare is replaced by removing it and adding another.');
			if (f.parent && (f.parent.type === 'REPLACING' || f.parent.type === 'SPARE')) problems.push('A replacement is already under way for this disk.');
			if (resilvering(pool)) problems.push('The pool is resilvering: wait for it to finish before replacing another disk.');
			const picked = checkNewDisks(input.disk ? [input.disk] : [], free, problems);
			if (!input.disk) problems.push('Pick the disk to put in its place.');
			const old = f.vdev.disk?.size ?? null;
			if (picked[0] && old && picked[0].size < old) problems.push(`${picked[0].name} (${sizeText(picked[0].size)}) is smaller than the disk it replaces (${sizeText(old)}).`);
			if (picked[0] && f.vdev.disk?.type && picked[0].type !== f.vdev.disk.type) warnings.push(`The new disk is ${picked[0].type} and the old one is ${f.vdev.disk.type}.`);
			if (f.vdev.status === 'ONLINE' && !f.parent) warnings.push('This disk is healthy and has nothing to rebuild it from: if the new disk fails while copying, the old one is still the only copy.');
			break;
		}
		case 'offline':
		case 'online': {
			const f = input.guid ? findVdev(pool, input.guid) : null;
			if (!f || !isLeaf(f.vdev) || !f.parent) {
				problems.push('Pick a disk that belongs to a mirror or RAIDZ group.');
				break;
			}
			if (['spare', 'cache'].includes(f.role)) problems.push('Pick a disk in a data, log, special or dedup group.');
			const r = redundancy(f.parent);
			if (!r) problems.push('This disk is not in a group that can lose a disk.');
			if (a === 'online') {
				if (f.vdev.status !== 'OFFLINE') problems.push(`This disk is ${f.vdev.status}, not OFFLINE.`);
			} else {
				if (f.vdev.status !== 'ONLINE') problems.push(`This disk is ${f.vdev.status}, not ONLINE.`);
				if (resilvering(pool)) problems.push('The pool is resilvering: wait for it to finish.');
				const down = f.parent.children.filter((c) => c.status !== 'ONLINE').length;
				if (r && down + 1 > r) problems.push(`Taking it offline would leave the group with no spare redundancy (${down} disk${down === 1 ? ' is' : 's are'} already not online): data could be lost if another disk fails, and with ${down + 1} out the group stops working.`);
				else if (r && down + 1 === r) warnings.push('With this disk offline, the group can not lose another disk.');
			}
			break;
		}
		case 'attach': {
			const f = input.guid ? findVdev(pool, input.guid) : null;
			if (!f || f.parent) {
				problems.push('Pick a mirror or a single-disk group to attach a disk to.');
				break;
			}
			if (f.role !== 'data') problems.push('Remora attaches disks only in the data groups.');
			const mirror = f.vdev.type === 'MIRROR';
			const single = isLeaf(f.vdev);
			if (!mirror && !single) problems.push('A disk can only be attached to a mirror or to a single disk, not to a RAIDZ group.');
			if (resilvering(pool)) problems.push('The pool is resilvering: wait for it to finish.');
			if (f.vdev.status !== 'ONLINE') problems.push(`The group is ${f.vdev.status}: replace its failed disk instead.`);
			const picked = checkNewDisks(input.disk ? [input.disk] : [], free, problems);
			if (!input.disk) problems.push('Pick the disk to attach.');
			const small = smallestDisk(f.vdev);
			if (picked[0] && small && picked[0].size < small) problems.push(`${picked[0].name} (${sizeText(picked[0].size)}) is smaller than the disk it would copy (${sizeText(small)}).`);
			if (single) warnings.push('The single disk becomes a two-disk mirror: the new disk is filled with a copy of it, which takes as long as the disk holds data.');
			break;
		}
		case 'detach': {
			const f = input.guid ? findVdev(pool, input.guid) : null;
			if (!f || !isLeaf(f.vdev) || !f.parent || f.parent.type !== 'MIRROR') {
				problems.push('Pick a disk that belongs to a mirror.');
				break;
			}
			if (f.role === 'spare') problems.push('Pick a disk in a mirror.');
			if (resilvering(pool)) problems.push('The pool is resilvering: wait for it to finish.');
			const others = f.parent.children.filter((c) => c !== f.vdev);
			if (others.length < 1) problems.push('A mirror needs at least one disk left.');
			else if (!others.some((c) => c.status === 'ONLINE')) problems.push('No other disk of the mirror is online: detaching this one would lose the data.');
			if (others.length === 1) warnings.push('The mirror is left with one disk: it has no redundancy until another is attached.');
			break;
		}
	}
	return done();
}

/** Detaching leaves a one-disk mirror, or adding a stripe group: the person must have read that there is no redundancy. */
export function needsNoRedundancyTick(input: PoolEditInput, pool: EditablePool): boolean {
	if (input.action === 'add-data') return dataLayout(pool) === 'STRIPE';
	if (input.action === 'detach' && input.guid) {
		const f = findVdev(pool, input.guid);
		return !!f?.parent && f.parent.children.length === 2;
	}
	return false;
}

/** The first reason the change can't go ahead, including the confirmation the person still owes; null when it can. */
export function editBlocked(input: PoolEditInput, pool: EditablePool, free: readonly FreeDisk[]): string | null {
	const check = checkEdit(input, pool, free);
	if (check.problems[0]) return check.problems[0];
	if (NEEDS_TYPED_NAME.has(input.action) && input.confirm !== pool.name) return 'Type the pool name to confirm.';
	if (needsNoRedundancyTick(input, pool) && !input.acceptNoRedundancy) return 'This leaves no redundancy: tick the box to say you have read that.';
	return null;
}

/** One line for the audit log and the confirmation: device names only, never serial numbers. */
export function describeEdit(input: PoolEditInput, pool: EditablePool): string {
	const name = pool.name;
	const found = input.guid ? findVdev(pool, input.guid) : null;
	const what = found ? vdevLabel(found.vdev) : (input.guid ?? '?');
	switch (input.action) {
		case 'add-data': {
			const groups = input.groups ?? [];
			const disks = groups.reduce((n, g) => n + g.length, 0);
			return `add data group to ${name} (${dataLayout(pool) ?? '?'}, ${groups.length === 1 ? 'one group' : `${groups.length} groups`}, ${disks} disk${disks === 1 ? '' : 's'}: ${groups.map((g) => g.join('+')).join(' | ')})`;
		}
		case 'add-log':
			return `add log device to ${name} (${(input.disks ?? []).length > 1 ? 'mirror' : 'single'}: ${(input.disks ?? []).join('+')})`;
		case 'add-cache':
			return `add cache device to ${name} (${(input.disks ?? []).join('+')})`;
		case 'add-spare':
			return `add spare to ${name} (${(input.disks ?? []).join('+')})`;
		case 'remove':
			return `remove ${found?.role ?? 'device'} ${what} from ${name}`;
		case 'replace':
			return `replace ${what} with ${input.disk ?? '?'} in ${name}`;
		case 'offline':
			return `take ${what} offline in ${name}`;
		case 'online':
			return `bring ${what} online in ${name}`;
		case 'attach':
			return `attach ${input.disk ?? '?'} to ${found && found.vdev.children.length ? `mirror (${what})` : what} in ${name}`;
		case 'detach':
			return `detach ${what} from its mirror in ${name}`;
		case 'autotrim':
			return `turn automatic TRIM ${input.enable ? 'on' : 'off'} for ${name}`;
	}
}
