/**
 * Locking and unlocking an encrypted dataset. `POST /api/datasets/encryption {action, …}`, one change per call.
 *
 * - **Lock** sends `pool.dataset.lock [name, {force_umount: false}]`: never forced, so a folder something has open stays mounted and TrueNAS says so.
 *   Only an unlocked **encryption root that uses a passphrase** (a dataset that takes its key from an ancestor is locked by locking the ancestor, and
 *   a key-format dataset could not be unlocked from here again), never a pool or a system dataset, and only when nothing uses it, at it or below it:
 *   no share or other attachment, no app mount, no iSCSI extent, NVMe-oF namespace or S3 bucket (a service that could not be read stops it). The
 *   caller types the dataset's name.
 * - **Unlock** sends `pool.dataset.unlock [name, {datasets: [{name, passphrase}]}]`: no `recursive`, no `force`, no key file, no hex key. Only a locked
 *   encryption root that uses a passphrase. A wrong passphrase changes nothing.
 * - **The passphrase** comes from the form, goes to TrueNAS once, and is never stored, logged, audited or returned: `Writer.run` scrubs it from errors
 *   and the audit target names only the dataset.
 *
 * `DATASET_WRITE` also allows `pool.dataset.change_key`, `inherit_parent_encryption_properties`, `export_key` and the rest: none is listed, so the
 * allowlist and this file are the line.
 */
import { type DatasetDetail, isProtectedDataset } from '../datasets.ts';
import { isPassphraseFormat } from '../encryption.ts';
import { asObject, datasetName } from './dataset-writes.ts';
import type { DatasetUses } from './dataset-move-writes.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export type EncryptionInput = LockInput | UnlockInput;

export interface LockInput {
	action: 'dataset-lock';
	name: string;
}

export interface UnlockInput {
	action: 'dataset-unlock';
	name: string;
	passphrase: string;
}

const KEYS = { 'dataset-lock': ['name', 'confirm'], 'dataset-unlock': ['name', 'passphrase'] } as const;

/** Takes the browser's JSON and nothing the action does not know: every other key is refused. */
export function parseEncryptionInput(raw: unknown): EncryptionInput {
	const action = raw && typeof raw === 'object' ? (raw as { action?: unknown }).action : undefined;
	if (typeof action !== 'string' || !Object.hasOwn(KEYS, action)) throw new InputError('Unknown encryption action.');
	const a = action as keyof typeof KEYS;
	const body = asObject(raw, ['action', ...KEYS[a]]);
	const name = datasetName(body.name, 'Dataset');
	if (isProtectedDataset(name)) throw new InputError('Remora leaves system datasets alone.');
	if (!name.includes('/')) throw new InputError('Remora never locks or unlocks a pool.');
	if (a === 'dataset-lock') {
		if (body.confirm !== name) throw new InputError('Type the dataset name to confirm.');
		return { action: a, name };
	}
	const passphrase = body.passphrase;
	if (typeof passphrase !== 'string' || passphrase === '') throw new InputError('Type the passphrase.');
	if (passphrase.length > 1024) throw new InputError('That is not a passphrase this dataset can have.');
	return { action: a, name, passphrase };
}

export interface EncryptionContext {
	target: DatasetDetail | null;
	uses: DatasetUses;
}

/** Why this can't be done now (null: go ahead), on a dataset read fresh. */
export function encryptionBlocked(input: EncryptionInput, ctx: EncryptionContext): string | null {
	const z = ctx.target;
	if (!z) return `${input.name} does not exist.`;
	if (z.type !== 'FILESYSTEM') return 'Only filesystems are locked or unlocked here, not volumes.';
	if (isProtectedDataset(z.name)) return 'This is a system dataset; Remora leaves it alone.';
	if (!z.encrypted || !z.encryption) return `${z.name} is not encrypted.`;
	if (z.encryption.root !== z.name) {
		const root = z.encryption.root;
		return root ? `${z.name} takes its key from ${root}. ${input.action === 'dataset-lock' ? 'Lock' : 'Unlock'} that one instead.` : `${z.name} does not hold its own key.`;
	}
	if (!isPassphraseFormat(z.encryption.keyFormat)) return `${z.name} is encrypted with a key, not a passphrase. Remora could not unlock it again, so it leaves it to TrueNAS.`;
	if (input.action === 'dataset-unlock') return z.locked ? null : `${z.name} is not locked.`;
	if (z.locked) return `${z.name} is locked already.`;
	if (z.attachments.length) return `It is in use: ${z.attachments.map((x) => `${x.type.toLowerCase()} ${x.names.slice(0, 3).join(', ')}`).join('; ')}. Take that out first.`;
	if (z.app_holds.length) return `Apps mount it: ${z.app_holds.map((a) => a.app).join(', ')}. Stop and detach those first.`;
	if (ctx.uses.usedBy.length) return `It is in use: ${ctx.uses.usedBy.join('; ')}. Take that out first.`;
	if (ctx.uses.unknown.length) return `Could not check whether ${ctx.uses.unknown.join(' or ')} uses it, so it is not locked.`;
	return null;
}

export interface JobOutcome {
	state: string;
	error: string | null;
	result: unknown;
}

export type JobWaiter = (jobId: number, timeoutMs: number) => Promise<JobOutcome>;

const JOB_TIMEOUT_MS = 120_000;

/** Sends a change that `encryptionBlocked` allowed, in exactly the shape described at the top, and waits for TrueNAS's job to end. */
export async function runEncryption(writer: Writer, actor: Actor, input: EncryptionInput, waiter: JobWaiter): Promise<void> {
	const started =
		input.action === 'dataset-lock'
			? await writer.run(actor, 'pool.dataset.lock', [input.name, { force_umount: false }], `lock dataset ${input.name}`)
			: await writer.run(actor, 'pool.dataset.unlock', [input.name, { datasets: [{ name: input.name, passphrase: input.passphrase }] }], `unlock dataset ${input.name}`, [input.passphrase]);
	if (started.jobId === undefined) throw new Error('TrueNAS did not start a job.');
	const redact = input.action === 'dataset-unlock' ? input.passphrase : null;
	const clean = (text: string) => (redact ? text.split(redact).join('…') : text);
	const outcome = await waiter(started.jobId, JOB_TIMEOUT_MS);
	// What TrueNAS says is for the person (a wrong passphrase, a folder that is busy), so it goes back as a refusal, not a server error.
	if (outcome.state !== 'SUCCESS') throw new InputError(clean(outcome.error ?? `The job ${outcome.state.toLowerCase()}.`));
	if (input.action === 'dataset-unlock') {
		const failed = (outcome.result as { failed?: Record<string, { error?: unknown }> } | null)?.failed;
		const mine = failed?.[input.name];
		if (mine) {
			const why = clean(typeof mine.error === 'string' && mine.error ? mine.error : 'The passphrase was not accepted.');
			writer.settleJobFailed(actor, 'pool.dataset.unlock', `unlock dataset ${input.name}`, started.jobId, why);
			throw new InputError(why);
		}
	}
}
