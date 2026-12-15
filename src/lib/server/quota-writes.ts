/**
 * User and group quotas on a filesystem. `GET /api/datasets/quotas?name=` reads them; `POST` sets or removes one, one per call.
 *
 * `pool.dataset.set_quota [dataset, [{quota_type, id, quota_value}]]` is sent with **exactly one entry**, of type USER or GROUP and nothing else:
 * never DATASET (the dataset editor's own quota fields use `pool.dataset.update`), never the object quotas (USEROBJ, GROUPOBJ), never a project quota.
 * A value of 0 removes the quota. `DATASET_WRITE` allows all of those and rename, promote and more: the allowlist and this file are the line.
 *
 * Only an ordinary, unlocked filesystem that is not a pool and not a system dataset (`editBlocked`). A quota under 1 MiB is refused, and so is root.
 * A quota below what the user already owns is allowed (nothing is deleted; they just can't write more until they free space): the form says so.
 */
import { isQuotaKind, quotaSizeProblem, quotaTargetProblem, type QuotaKind, type AccountQuotaRow } from '../quota.ts';
import type { DatasetDetail } from '../datasets.ts';
import { formatBytes } from '../format.ts';
import { asObject, datasetName } from './dataset-writes.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export interface SetQuotaInput {
	action: 'quota-set';
	name: string;
	kind: QuotaKind;
	/** The uid or gid as typed, or a name; TrueNAS resolves it. */
	id: string;
	/** Bytes. */
	size: number;
}

export interface RemoveQuotaInput {
	action: 'quota-remove';
	name: string;
	kind: QuotaKind;
	id: string;
}

export type QuotaInput = SetQuotaInput | RemoveQuotaInput;

const KEYS = { 'quota-set': ['name', 'kind', 'id', 'size'], 'quota-remove': ['name', 'kind', 'id'] } as const;

export function parseQuotaInput(raw: unknown): QuotaInput {
	const action = raw && typeof raw === 'object' ? (raw as { action?: unknown }).action : undefined;
	if (typeof action !== 'string' || !Object.hasOwn(KEYS, action)) throw new InputError('Unknown quota action.');
	const a = action as keyof typeof KEYS;
	const body = asObject(raw, ['action', ...KEYS[a]]);
	const name = datasetName(body.name, 'Dataset');
	if (!isQuotaKind(body.kind)) throw new InputError('A quota is for a user or a group.');
	const id = typeof body.id === 'string' ? body.id.trim() : typeof body.id === 'number' ? String(body.id) : '';
	const problem = quotaTargetProblem(body.kind, id);
	if (problem) throw new InputError(problem);
	if (a === 'quota-remove') return { action: a, name, kind: body.kind, id };
	if (typeof body.size !== 'number') throw new InputError('The quota must be a number of bytes.');
	const sizeProblem = quotaSizeProblem(body.size);
	if (sizeProblem) throw new InputError(sizeProblem);
	return { action: a, name, kind: body.kind, id, size: body.size };
}

export interface QuotaContext {
	target: DatasetDetail | null;
	/** The dataset's quotas of this kind, read fresh; null when they could not be read. */
	rows: readonly AccountQuotaRow[] | null;
}

/** The row an input points at: by uid or gid when it is a number, else by name (case as TrueNAS reports it). */
export function findQuotaRow(input: Pick<QuotaInput, 'kind' | 'id'>, rows: readonly AccountQuotaRow[]): AccountQuotaRow | undefined {
	const numeric = /^[0-9]+$/.test(input.id) ? Number(input.id) : null;
	return rows.find((r) => r.kind === input.kind && (numeric !== null ? r.id === numeric : r.name === input.id));
}

/** Why the change can't be made, against the state just read (null: it can). */
export function quotaBlocked(input: QuotaInput, ctx: QuotaContext): string | null {
	const t = ctx.target;
	if (!t) return `No dataset ${input.name}.`;
	if (t.edit_blocked) return t.edit_blocked;
	if (!t.name.includes('/')) return 'This is a pool, not a dataset: Remora sets user and group quotas on datasets only.';
	if (!ctx.rows) return 'The current quotas could not be read, so nothing is changed.';
	const row = findQuotaRow(input, ctx.rows);
	if (input.action === 'quota-remove') {
		if (!row || row.quota === null) return `${input.id} has no quota on ${t.name}.`;
		return null;
	}
	if (row && row.quota === input.size) return `${input.id} has that quota already.`;
	return null;
}

/** The audit target names who and how much, never anything else. */
export function runQuota(writer: Writer, actor: Actor, input: QuotaInput) {
	const who = `${input.kind === 'USER' ? 'user' : 'group'} ${input.id}`;
	const value = input.action === 'quota-set' ? input.size : 0;
	const target = input.action === 'quota-set' ? `set quota of ${who} on ${input.name} to ${formatBytes(input.size)}` : `remove quota of ${who} on ${input.name}`;
	return writer.run(actor, 'pool.dataset.set_quota', [input.name, [{ quota_type: input.kind, id: input.id, quota_value: value }]], target);
}
