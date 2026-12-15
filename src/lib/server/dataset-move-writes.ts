/**
 * Renaming or moving a dataset, and promoting a clone. `POST /api/datasets/rename` and `/api/datasets/promote`, one change per call.
 *
 * - **Rename / move** sends `pool.dataset.rename [name, {new_name, force: true}]` and nothing else: never `recursive` (that is for snapshots), and
 *   `force` only because TrueNAS 27 refuses every rename without it ("No safety checks are performed when renaming ZFS resources; this may break
 *   existing usages. If you understand the risks, please set force", seen on file03 2026-12-15). `force` is not a choice anyone is offered: the browser
 *   can not send it, and it is added here after this file has done the checking TrueNAS does not do: the dataset must be an ordinary, unlocked, unencrypted filesystem that nothing uses (no share, app mount, snapshot task, iSCSI
 *   extent, NVMe-oF namespace or S3 bucket, at it or below it, and nothing on the writable list), the new name must be free, in the same pool and
 *   under an ordinary unencrypted filesystem (or the pool), and the caller types the current name. Volumes are not renamed (an iSCSI extent or
 *   an NVMe-oF namespace finds a volume by name).
 * - **Promote** sends `pool.dataset.promote [name]` and nothing else, for a clone only. It swaps the parent and the clone: the snapshot the clone
 *   came from, and every older snapshot, move to the clone, and the dataset it was cloned from becomes the clone. Nothing is copied or deleted and
 *   promoting the other one undoes it, but a periodic snapshot task on the old parent would find its snapshots gone, so that needs a tick.
 *
 * `DATASET_WRITE` allows more (set_quota, change_key, lock, unlock): the allowlist and this file are the line.
 */
import { isAtOrBelow, originDataset, parentName, renameNameProblem } from '../dataset-move.ts';
import { type DatasetDetail, isProtectedDataset } from '../datasets.ts';
import type { SnapshotTask } from '../live.ts';
import { coverage as taskCoverage } from '../snapshots.ts';
import { coverage as writableCoverage, type WritableRule } from '../writable.ts';
import { asObject, datasetName } from './dataset-writes.ts';
import { editBlocked } from './datasets.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export type MoveInput = RenameInput | PromoteInput;

export interface RenameInput {
	action: 'dataset-rename';
	name: string;
	newName: string;
}

export interface PromoteInput {
	action: 'dataset-promote';
	name: string;
	/** Ticked when a periodic snapshot task covers the dataset the clone came from. */
	acceptTaskSnapshots: boolean;
}

export function parseRenameInput(raw: unknown): RenameInput {
	const body = asObject(raw, ['name', 'newName', 'confirm']);
	const name = datasetName(body.name, 'Dataset');
	if (!name.includes('/')) throw new InputError('Remora never renames a pool.');
	if (isProtectedDataset(name)) throw new InputError('Remora leaves system datasets alone.');
	const newName = typeof body.newName === 'string' ? body.newName.trim() : '';
	const problem = renameNameProblem(name, newName);
	if (problem) throw new InputError(problem);
	if (body.confirm !== name) throw new InputError('Type the current dataset name to confirm.');
	return { action: 'dataset-rename', name, newName };
}

export function parsePromoteInput(raw: unknown): PromoteInput {
	const body = asObject(raw, ['name', 'confirm', 'acceptTaskSnapshots']);
	const name = datasetName(body.name, 'Dataset');
	if (!name.includes('/')) throw new InputError('A pool is not a clone.');
	if (isProtectedDataset(name)) throw new InputError('Remora leaves system datasets alone.');
	if (body.acceptTaskSnapshots !== undefined && typeof body.acceptTaskSnapshots !== 'boolean') throw new InputError('acceptTaskSnapshots must be true or false.');
	if (body.confirm !== name) throw new InputError('Type the dataset name to confirm.');
	return { action: 'dataset-promote', name, acceptTaskSnapshots: body.acceptTaskSnapshots === true };
}

/** What uses a dataset by name or path rather than through `pool.dataset.attachments`. Anything that could not be read is listed as unknown. */
export interface DatasetUses {
	usedBy: string[];
	unknown: string[];
}

/** Everything the checks need, all read fresh. */
export interface MoveContext {
	/** The dataset asked about. */
	target: DatasetDetail | null;
	/** Rename: the dataset the new name would sit in (the pool, or a dataset), and what is at the new name already. */
	newParent: DatasetDetail | null;
	existing: DatasetDetail | null;
	uses: DatasetUses;
	tasks: readonly SnapshotTask[];
	/** The writable list; null when this Remora has none. */
	writable: readonly WritableRule[] | null;
}

function datasetBlocked(d: DatasetDetail, what: string): string | null {
	const edit = editBlocked(d.name, d.type, d.locked);
	if (edit) return edit;
	if (d.encrypted) return `${what} is encrypted. Remora does not move encrypted datasets: their keys are tied to where they sit.`;
	return null;
}

/** Why the change can't be made (null: it can). */
export function moveBlocked(input: MoveInput, ctx: MoveContext): string | null {
	const z = ctx.target;
	if (!z) return `${input.name} does not exist.`;
	if (input.action === 'dataset-promote') return promoteBlocked(input, z, ctx);
	const base = datasetBlocked(z, 'This dataset');
	if (base) return base;
	const parent = ctx.newParent;
	const parentOfNew = parentName(input.newName);
	if (!parent) return `${parentOfNew} does not exist.`;
	if (parent.type !== 'FILESYSTEM') return `${parentOfNew} is not a filesystem (or a pool), so nothing can sit in it.`;
	const parentProblem = parentOfNew.includes('/') ? datasetBlocked(parent, parentOfNew) : parent.locked ? `${parentOfNew} is locked.` : null;
	if (parentProblem) return parentProblem;
	if (ctx.existing) return `${input.newName} exists already.`;
	if (z.attachments.length) return `It is in use: ${z.attachments.map((x) => `${x.type.toLowerCase()} ${x.names.slice(0, 3).join(', ')}`).join('; ')}. Take that out first: TrueNAS would not follow the new name.`;
	if (z.app_holds.length) return `Apps mount it: ${z.app_holds.map((a) => a.app).join(', ')}. Take that out first.`;
	if (ctx.uses.usedBy.length) return `It is in use: ${ctx.uses.usedBy.join('; ')}. Take that out first.`;
	if (ctx.uses.unknown.length) return `Could not check whether ${ctx.uses.unknown.join(' or ')} uses it, so it is not renamed.`;
	const tasks = ctx.tasks.filter((t) => typeof t.dataset === 'string' && isAtOrBelow(t.dataset, input.name));
	if (tasks.length) return `A periodic snapshot task is set for ${tasks[0]!.dataset}. Delete it (Snapshots page) and make a new one for the new name afterwards.`;
	// A recursive task on a dataset above keeps working only if the new place is inside it too.
	const before = taskCoverage(input.name, ctx.tasks);
	if (before.kind === 'covered' && taskCoverage(input.newName, ctx.tasks).kind !== 'covered') {
		return `The snapshot task for ${before.task.dataset} covers it, but would not cover the new place. Change the task first.`;
	}
	if (ctx.writable) {
		const inside = ctx.writable.find((r) => isAtOrBelow(r.dataset, input.name));
		if (inside) return `${inside.dataset} is on the writable list. Take it off first (dataset editor, "Files page" section) and put the new name on afterwards.`;
		const stale = writableCoverage(ctx.writable, input.newName).rule;
		if (stale) return `${stale.dataset} is on the writable list, so the new name would become writable at once. Take it off the list first.`;
	}
	return null;
}

function promoteBlocked(input: PromoteInput, z: DatasetDetail, ctx: MoveContext): string | null {
	const base = datasetBlocked(z, 'This dataset');
	if (base) return base;
	if (!z.origin) return `${z.name} is not a clone, so there is nothing to promote.`;
	const origin = originDataset(z.origin);
	if (isProtectedDataset(origin)) return 'The dataset it was cloned from is a system dataset; Remora leaves it alone.';
	const cover = taskCoverage(origin, ctx.tasks);
	if ((cover.kind === 'covered' || cover.kind === 'disabled') && !input.acceptTaskSnapshots) {
		return `A periodic snapshot task for ${cover.task.dataset} covers ${origin}: its snapshots up to ${z.origin} would move to ${z.name} and the task would no longer find them. Tick the box to go on anyway.`;
	}
	return null;
}

/** Sends a change that `moveBlocked` allowed, each in exactly the shape described at the top. */
export function runMove(writer: Writer, actor: Actor, input: MoveInput) {
	if (input.action === 'dataset-rename') {
		return writer.run(actor, 'pool.dataset.rename', [input.name, { new_name: input.newName, force: true }], `rename dataset ${input.name} to ${input.newName}`);
	}
	return writer.run(actor, 'pool.dataset.promote', [input.name], `promote clone ${input.name}`);
}

/** The three services that name a dataset by path rather than as an attachment, as far as `datasetUses` needs them. */
export interface DatasetUsers {
	iscsi(): Promise<{ extents: Array<{ name: string; backing: string }>; problems: string[] }>;
	nvmeof(): Promise<{ subsystems: Array<{ name: string; namespaces: Array<{ path: string; nsid: number | null }> }>; problems: string[] }>;
	s3(): Promise<{ buckets: Array<{ name: string; dataset: string }>; problems: string[] }>;
}

const underPath = (path: string, dataset: string) => path === `zvol/${dataset}` || path.startsWith(`zvol/${dataset}/`) || path === `/mnt/${dataset}` || path.startsWith(`/mnt/${dataset}/`);

/** Which iSCSI extents, NVMe-oF namespaces and S3 buckets sit at this dataset or below it, read fresh. A service that could not be read is unknown, never "not used". */
export async function datasetUses(name: string, users: DatasetUsers): Promise<DatasetUses> {
	const uses: DatasetUses = { usedBy: [], unknown: [] };
	try {
		const iscsi = await users.iscsi();
		if (iscsi.problems.length) uses.unknown.push('iSCSI');
		for (const e of iscsi.extents) if (underPath(e.backing, name)) uses.usedBy.push(`iSCSI extent ${e.name}`);
	} catch {
		uses.unknown.push('iSCSI');
	}
	try {
		const nvme = await users.nvmeof();
		if (nvme.problems.length) uses.unknown.push('NVMe-oF');
		for (const s of nvme.subsystems) for (const n of s.namespaces) if (underPath(n.path, name)) uses.usedBy.push(`NVMe-oF namespace of ${s.name}`);
	} catch {
		uses.unknown.push('NVMe-oF');
	}
	try {
		const s3 = await users.s3();
		if (s3.problems.length) uses.unknown.push('S3');
		for (const b of s3.buckets) if (isAtOrBelow(b.dataset, name)) uses.usedBy.push(`S3 bucket ${b.name}`);
	} catch {
		uses.unknown.push('S3');
	}
	return uses;
}
