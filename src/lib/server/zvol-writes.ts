/**
 * Creating a volume (zvol), making one larger and deleting an unused one. One `POST /api/zvols {action, …}` per change.
 *
 * - **Create** sends `pool.dataset.create` with `{name, type: 'VOLUME', volsize, sparse, create_ancestors: false}` and, only when chosen, `volblocksize`,
 *   `comments` and `compression`. Never `force_size` (TrueNAS then refuses a size that does not fit), never encryption options.
 * - **Grow** sends `pool.dataset.update [name, {volsize}]` and nothing else, and only to a size larger than the volume has. Never smaller: that
 *   would cut the end off a disk and whatever is stored there.
 * - **Delete** sends `pool.dataset.delete [name, {recursive: false, force: false}]`, only for a volume with no snapshot and that nothing uses
 *   (`pool.dataset.attachments`, no iSCSI extent and no NVMe-oF namespace names it; a part that could not be read stops the delete), with its name typed.
 *
 * `DATASET_WRITE` and `DATASET_DELETE` allow more (rename, promote, set_quota, …): the allowlist and this file are the line.
 * Everything is checked again here against a freshly read state before a call is sent (`zvolBlocked`).
 */
import { BLOCK_SIZE_TEXT, isBlockSize, zvolFitProblem, zvolPath, zvolSizeProblem, type ZvolBlockSize, type ZvolUsage } from '../zvol.ts';
import { type DatasetDetail, isDatasetComponent, isProtectedDataset } from '../datasets.ts';
import { formatBytes } from '../format.ts';
import { asObject, datasetName, parseChanges } from './dataset-writes.ts';
import { editBlocked } from './datasets.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export type ZvolInput = CreateZvolInput | GrowZvolInput | DeleteZvolInput;

export interface CreateZvolInput {
	action: 'zvol-create';
	/** The filesystem (or pool) the volume goes in; the new name is `${parent}/${name}`. */
	parent: string;
	name: string;
	/** Bytes. */
	size: number;
	/** Null: TrueNAS's own default. */
	blockSize: ZvolBlockSize | null;
	/** Thin: space is taken only as data is written. Otherwise the whole size is reserved at once. */
	sparse: boolean;
	comments: string | null;
	compression: string | null;
}

export interface GrowZvolInput {
	action: 'zvol-grow';
	name: string;
	/** The new size, bytes. */
	size: number;
}

export interface DeleteZvolInput {
	action: 'zvol-delete';
	name: string;
}

const KEYS = {
	'zvol-create': ['parent', 'name', 'size', 'blockSize', 'sparse', 'comments', 'compression'],
	'zvol-grow': ['name', 'size'],
	'zvol-delete': ['name', 'confirm']
} as const;

function sizeValue(v: unknown): number {
	if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw new InputError('The size must be a number of bytes.');
	return v;
}

/** Takes the browser's JSON and nothing the action does not know: every other key is refused. */
export function parseZvolInput(raw: unknown): ZvolInput {
	const action = raw && typeof raw === 'object' ? (raw as { action?: unknown }).action : undefined;
	if (typeof action !== 'string' || !Object.hasOwn(KEYS, action)) throw new InputError('Unknown volume action.');
	const a = action as keyof typeof KEYS;
	const body = asObject(raw, ['action', ...KEYS[a]]);
	switch (a) {
		case 'zvol-create': {
			const parent = datasetName(body.parent, 'Parent');
			if (isProtectedDataset(parent)) throw new InputError('Remora leaves system datasets alone.');
			const name = typeof body.name === 'string' ? body.name.trim() : '';
			if (!isDatasetComponent(name) || name.startsWith('.')) throw new InputError('A volume name uses letters, digits and _ . : - only (no spaces or /), and starts with a letter or digit.');
			let blockSize: ZvolBlockSize | null = null;
			if (body.blockSize !== undefined && body.blockSize !== null) {
				if (!isBlockSize(body.blockSize)) throw new InputError('Pick one of the block sizes offered (4 KiB to 128 KiB).');
				blockSize = body.blockSize;
			}
			if (body.sparse !== undefined && typeof body.sparse !== 'boolean') throw new InputError('Thin must be on or off.');
			const changes = parseChanges(body, ['comments', 'compression']);
			const size = sizeValue(body.size);
			const problem = zvolSizeProblem(size, blockSize);
			if (problem) throw new InputError(problem);
			return { action: a, parent, name, size, blockSize, sparse: body.sparse === true, comments: changes.comments?.length ? changes.comments : null, compression: changes.compression && changes.compression !== 'INHERIT' ? changes.compression : null };
		}
		case 'zvol-grow': {
			const name = datasetName(body.name, 'Volume');
			if (!name.includes('/')) throw new InputError('A pool is not a volume.');
			return { action: a, name, size: sizeValue(body.size) };
		}
		case 'zvol-delete': {
			const name = datasetName(body.name, 'Volume');
			if (!name.includes('/')) throw new InputError('Remora never deletes a pool.');
			if (isProtectedDataset(name)) throw new InputError('Remora leaves system datasets alone.');
			if (body.confirm !== name) throw new InputError('Type the volume name to confirm.');
			return { action: a, name };
		}
	}
}

/** What the checks need, all read fresh: the filesystem a new volume goes in, the volume asked about, and what uses it. */
export interface ZvolContext {
	/** The parent of a new volume (create only). */
	parent: DatasetDetail | null;
	/** The dataset named `parent/name` (create) or `name` (grow, delete), when there is one. */
	target: DatasetDetail | null;
	usage: ZvolUsage;
}

const text = (bytes: number) => formatBytes(bytes);

/** Why the change can't be made (null: it can). */
export function zvolBlocked(input: ZvolInput, ctx: ZvolContext): string | null {
	switch (input.action) {
		case 'zvol-create': {
			const parent = ctx.parent;
			if (!parent) return `${input.parent} does not exist.`;
			if (parent.type !== 'FILESYSTEM') return `${input.parent} is not a filesystem (or a pool): a volume can't hold a volume.`;
			const edit = editBlocked(parent.name, parent.type, parent.locked);
			if (edit) return `${input.parent}: ${edit}`;
			if (ctx.target) return `${input.parent}/${input.name} exists already.`;
			return zvolFitProblem(input.size, parent.available, input.sparse, text);
		}
		case 'zvol-grow': {
			const z = ctx.target;
			if (!z) return `${input.name} does not exist.`;
			const base = volumeBlocked(z);
			if (base) return base;
			const now = z.volume?.size ?? null;
			if (now === null) return 'TrueNAS did not say how large the volume is now.';
			if (input.size <= now) return `The volume is ${text(now)} already. Remora only makes a volume larger: a smaller one cuts the end off the disk.`;
			const problem = zvolSizeProblem(input.size, z.volume?.blockSize ?? null);
			if (problem) return problem;
			if (!z.volume?.sparse && z.available !== null && input.size - now > z.available) {
				return `Growing by ${text(input.size - now)} needs that much free space and there is ${text(z.available)}.`;
			}
			// TrueNAS keeps a volume under 80% of what it could use: the space left, plus the volume's own reservation when it is full size.
			return zvolFitProblem(input.size, z.available === null ? null : z.volume?.sparse ? z.available : z.available + now, true, text);
		}
		case 'zvol-delete': {
			const z = ctx.target;
			if (!z) return `${input.name} does not exist.`;
			const base = volumeBlocked(z);
			if (base) return base;
			if (z.snapshots > 0) return `It has ${z.snapshots} snapshot${z.snapshots === 1 ? '' : 's'}. Delete those first (on the Snapshots page).`;
			if (z.children > 0) return `It has ${z.children} dataset${z.children === 1 ? '' : 's'} below it.`;
			if (z.attachments.length) return `It is in use: ${z.attachments.map((x) => `${x.type.toLowerCase()} ${x.names.slice(0, 3).join(', ')}`).join('; ')}.`;
			if (ctx.usage.usedBy.length) return `It is in use: ${ctx.usage.usedBy.join('; ')}. Remove that first.`;
			if (ctx.usage.unknown.length) return `Could not check whether ${ctx.usage.unknown.join(' or ')} uses it, so it is not deleted.`;
			return null;
		}
	}
}

function volumeBlocked(z: DatasetDetail): string | null {
	if (z.type !== 'VOLUME') return `${z.name} is not a volume.`;
	if (isProtectedDataset(z.name)) return 'This is a system dataset; Remora leaves it alone.';
	if (z.locked) return 'This volume is locked (encrypted); unlock it first.';
	return null;
}

/** Sends a change that `zvolBlocked` allowed, each in exactly the shape described at the top. */
export function runZvol(writer: Writer, actor: Actor, input: ZvolInput, ctx: ZvolContext) {
	switch (input.action) {
		case 'zvol-create': {
			const name = `${input.parent}/${input.name}`;
			const data = {
				name,
				type: 'VOLUME' as const,
				volsize: input.size,
				sparse: input.sparse,
				create_ancestors: false,
				...(input.blockSize !== null ? { volblocksize: BLOCK_SIZE_TEXT[input.blockSize] } : {}),
				...(input.comments !== null ? { comments: input.comments } : {}),
				...(input.compression !== null ? { compression: input.compression as 'OFF' | 'LZ4' | 'ZSTD' | 'GZIP' | 'ZLE' } : {})
			};
			// The audit names the settings, never the comment's text.
			const extras = [input.blockSize !== null ? `${BLOCK_SIZE_TEXT[input.blockSize]} blocks` : null, input.comments !== null ? 'comment' : null, input.compression !== null ? `compression ${input.compression}` : null].filter(Boolean);
			return writer.run(actor, 'pool.dataset.create', [data], `create volume ${name} (${text(input.size)}, ${input.sparse ? 'thin' : 'full size'}${extras.length ? `, ${extras.join(', ')}` : ''})`);
		}
		case 'zvol-grow': {
			const was = ctx.target?.volume?.size;
			return writer.run(actor, 'pool.dataset.update', [input.name, { volsize: input.size }], `grow volume ${input.name} from ${was ? text(was) : 'its size'} to ${text(input.size)}`);
		}
		case 'zvol-delete':
			return writer.run(actor, 'pool.dataset.delete', [input.name, { recursive: false, force: false }], `delete volume ${input.name}`);
	}
}

/** The two services that can hold a volume, as far as `zvolUsage` needs them. */
export interface ZvolUsers {
	iscsi(): Promise<{ extents: Array<{ name: string; backing: string }>; problems: string[] }>;
	nvmeof(): Promise<{ subsystems: Array<{ name: string; namespaces: Array<{ path: string; nsid: number | null }> }>; problems: string[] }>;
}

/** Which iSCSI extents and NVMe-oF namespaces name this volume, read fresh. Anything that could not be read is listed as unknown, never taken as "not used". */
export async function zvolUsage(name: string, users: ZvolUsers): Promise<ZvolUsage> {
	const path = zvolPath(name);
	const usage: ZvolUsage = { usedBy: [], unknown: [] };
	try {
		const iscsi = await users.iscsi();
		if (iscsi.problems.length) usage.unknown.push('iSCSI');
		for (const e of iscsi.extents) if (e.backing === path) usage.usedBy.push(`iSCSI extent ${e.name}`);
	} catch {
		usage.unknown.push('iSCSI');
	}
	try {
		const nvme = await users.nvmeof();
		if (nvme.problems.length) usage.unknown.push('NVMe-oF');
		for (const s of nvme.subsystems) for (const n of s.namespaces) if (n.path === path) usage.usedBy.push(`NVMe-oF namespace ${n.nsid ?? ''} of ${s.name}`.replace('namespace  of', 'namespace of'));
	} catch {
		usage.unknown.push('NVMe-oF');
	}
	return usage;
}
