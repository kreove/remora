/**
 * Changing, creating and deleting datasets. Only filesystems, and only a handful of settings:
 * comment, quotas and reservations, compression, atime, read-only, snapshot visibility, record size,
 * sync (turning it off needs `acceptSyncOff`), copies and exec. Encryption, ACLs and dedup stay in the official UI.
 *
 * Delete is never recursive and never forced, and the server checks (again) that the dataset
 * has no children, snapshots or users before it asks TrueNAS.
 */
import { ALERT_KEYS, CREATE_CHOICE_KEYS, type AlertKey, type AlertPercent, alertPairProblem, CHOICES, type ChoiceKey, isDatasetComponent, isProtectedDataset, MIN_QUOTA, parseAlertPercent, SIZE_KEYS, type SizeKey, SYNC_OFF_WARNING } from '../datasets.ts';
import { NO_RECOVERY_WARNING, passphraseProblem } from '../encryption.ts';
import { InputError } from './shares.ts';
import { isDatasetName } from './snapshots.ts';
import type { Actor, Writer } from './writer.ts';

export interface DatasetChanges {
	comments?: string;
	quota?: number | null;
	refquota?: number | null;
	reservation?: number | null;
	refreservation?: number | null;
	compression?: string;
	atime?: string;
	readonly?: string;
	snapdir?: string;
	recordsize?: string;
	sync?: string;
	copies?: string;
	exec?: string;
	quota_warning?: AlertPercent;
	quota_critical?: AlertPercent;
	refquota_warning?: AlertPercent;
	refquota_critical?: AlertPercent;
}

export const SHARE_TYPES = ['GENERIC', 'SMB', 'NFS', 'MULTIPROTOCOL'] as const;

export interface CreateDatasetInput {
	/** Parent dataset; the new one is `${parent}/${name}`. */
	parent: string;
	name: string;
	shareType: (typeof SHARE_TYPES)[number];
	/** A passphrase makes the new dataset an encryption root (never a generated or hex key); null leaves it as its parent is. */
	passphrase: string | null;
	changes: Pick<DatasetChanges, 'comments' | 'quota' | 'quota_warning' | 'quota_critical' | 'compression' | 'atime' | 'recordsize' | 'sync' | 'copies' | 'exec'>;
}

export function asObject(raw: unknown, allowed: readonly string[]): Record<string, unknown> {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
	if (unknown.length) throw new InputError(`Not accepted here: ${unknown.join(', ')}.`);
	return body;
}

export function datasetName(value: unknown, field: string): string {
	const name = typeof value === 'string' ? value.trim() : '';
	if (!isDatasetName(name) || name.includes(' ')) throw new InputError(`${field} is not a dataset name.`);
	return name;
}

function size(value: unknown, field: string): number | null {
	if (value === null || value === 0) return null;
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new InputError(`${field} must be a size in bytes, or empty for none.`);
	if ((field === FIELD_NAMES.quota || field === FIELD_NAMES.refquota) && value < MIN_QUOTA) throw new InputError(`${field} must be at least 1 GiB, or empty for none.`);
	return value;
}

const FIELD_NAMES: Record<string, string> = {
	quota: 'Quota',
	refquota: 'Quota for the dataset itself',
	reservation: 'Reservation',
	refreservation: 'Reservation for the dataset itself'
};

const ALERT_NAMES: Record<AlertKey, string> = {
	quota_warning: 'Quota warning level',
	quota_critical: 'Quota critical level',
	refquota_warning: 'Warning level for the dataset itself',
	refquota_critical: 'Critical level for the dataset itself'
};

/** Only fields present are changed. */
export function parseChanges(body: Record<string, unknown>, allowed: readonly string[]): DatasetChanges {
	const out: DatasetChanges = {};
	if (allowed.includes('comments') && body.comments !== undefined) {
		if (typeof body.comments !== 'string') throw new InputError('Comment must be text.');
		const c = body.comments.trim();
		if (c.length > 1024) throw new InputError('Comment is longer than 1024 characters.');
		if (/[\u0000-\u001f]/.test(c)) throw new InputError('Comment must not contain control characters.');
		out.comments = c;
	}
	for (const key of SIZE_KEYS) {
		if (allowed.includes(key) && body[key] !== undefined) out[key as SizeKey] = size(body[key], FIELD_NAMES[key]!);
	}
	for (const key of ALERT_KEYS) {
		if (!allowed.includes(key) || body[key] === undefined) continue;
		const v = parseAlertPercent(body[key]);
		if (v === undefined) throw new InputError(`${ALERT_NAMES[key]} must be a whole number from 0 to 100, or INHERIT.`);
		out[key as AlertKey] = v;
	}
	const pairs: Array<[AlertKey, AlertKey, string]> = [
		['quota_warning', 'quota_critical', 'Quota'],
		['refquota_warning', 'refquota_critical', 'Quota for the dataset itself']
	];
	for (const [w, c, what] of pairs) {
		const lo = out[w];
		const hi = out[c];
		const bad = alertPairProblem(typeof lo === 'number' ? lo : null, typeof hi === 'number' ? hi : null);
		if (bad) throw new InputError(`${what}: ${bad}`);
	}
	for (const key of Object.keys(CHOICES) as ChoiceKey[]) {
		const v = body[key];
		if (!allowed.includes(key) || v === undefined) continue;
		if (typeof v !== 'string' || !CHOICES[key].includes(v)) throw new InputError(`${key} must be one of ${CHOICES[key].join(', ')}.`);
		out[key] = v;
	}
	return out;
}

const EDITABLE = ['comments', ...SIZE_KEYS, ...ALERT_KEYS, ...Object.keys(CHOICES)];

export function parseUpdateDatasetInput(raw: unknown): { name: string; changes: DatasetChanges } {
	const body = asObject(raw, ['name', 'acceptSyncOff', ...EDITABLE]);
	const name = datasetName(body.name, 'Dataset');
	if (isProtectedDataset(name)) throw new InputError('Remora leaves system datasets alone.');
	const changes = parseChanges(body, EDITABLE);
	if (Object.keys(changes).length === 0) throw new InputError('Nothing to change.');
	if (changes.sync === 'DISABLED' && body.acceptSyncOff !== true) throw new InputError(`${SYNC_OFF_WARNING} Tick the box to accept that.`);
	return { name, changes };
}

export function parseCreateDatasetInput(raw: unknown): CreateDatasetInput {
	const body = asObject(raw, ['parent', 'name', 'shareType', 'comments', 'quota', 'quota_warning', 'quota_critical', 'acceptSyncOff', 'encrypt', 'passphrase', 'acceptNoRecovery', ...CREATE_CHOICE_KEYS]);
	const parent = datasetName(body.parent, 'Parent');
	if (isProtectedDataset(parent)) throw new InputError('Remora leaves system datasets alone.');
	const name = typeof body.name === 'string' ? body.name.trim() : '';
	if (!isDatasetComponent(name) || name.startsWith('.')) throw new InputError('A dataset name uses letters, digits and _ . : - only (no spaces or /), and starts with a letter or digit.');
	const shareType = body.shareType === undefined ? 'GENERIC' : body.shareType;
	if (!SHARE_TYPES.includes(shareType as never)) throw new InputError(`Type must be one of ${SHARE_TYPES.join(', ')}.`);
	const changes = parseChanges(body, ['comments', 'quota', 'quota_warning', 'quota_critical', ...CREATE_CHOICE_KEYS]);
	// A new dataset inherits anyway: INHERIT is not sent.
	for (const key of CREATE_CHOICE_KEYS) if (changes[key] === 'INHERIT') delete changes[key];
	if (changes.sync === 'DISABLED' && body.acceptSyncOff !== true) throw new InputError(`${SYNC_OFF_WARNING} Tick the box to accept that.`);
	let passphrase: string | null = null;
	if (body.encrypt !== undefined && typeof body.encrypt !== 'boolean') throw new InputError('encrypt must be true or false.');
	if (body.encrypt === true) {
		const problem = passphraseProblem(body.passphrase);
		if (problem) throw new InputError(problem);
		if (body.acceptNoRecovery !== true) throw new InputError(`${NO_RECOVERY_WARNING} Tick the box to accept that.`);
		passphrase = body.passphrase as string;
	} else if (body.passphrase !== undefined || body.acceptNoRecovery !== undefined) {
		throw new InputError('A passphrase only goes with encrypt.');
	}
	return { parent, name, shareType: shareType as CreateDatasetInput['shareType'], passphrase, changes };
}

export function parseDeleteDatasetInput(raw: unknown): { name: string } {
	const body = asObject(raw, ['name', 'confirm']);
	const name = datasetName(body.name, 'Dataset');
	if (!name.includes('/')) throw new InputError('Remora never deletes a pool.');
	if (isProtectedDataset(name)) throw new InputError('Remora leaves system datasets alone.');
	if (body.confirm !== name) throw new InputError('Type the dataset name to confirm.');
	return { name };
}

/** What TrueNAS's update call takes: the keys it names, `comments` for the comment, sizes in bytes. */
function toParams(changes: DatasetChanges): Record<string, unknown> {
	const p: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(changes)) {
		// reservations take 0 for "none"; the quotas take null
		p[k] = v === null && (k === 'reservation' || k === 'refreservation') ? 0 : k === 'copies' && v !== 'INHERIT' ? Number(v) : v;
	}
	return p;
}

export function updateDataset(writer: Writer, actor: Actor, name: string, changes: DatasetChanges) {
	// The audit names the settings changed, never their values.
	return writer.run(actor, 'pool.dataset.update', [name, toParams(changes)], `dataset ${name} (${Object.keys(changes).join(', ')})`);
}

export function createDataset(writer: Writer, actor: Actor, input: CreateDatasetInput) {
	const name = `${input.parent}/${input.name}`;
	// Encrypted: a new encryption root with the person's passphrase (the algorithm and iterations are TrueNAS's defaults). The passphrase is scrubbed from errors and never in the audit target.
	const encryption = input.passphrase === null ? {} : { encryption: true, inherit_encryption: false, encryption_options: { generate_key: false, passphrase: input.passphrase } };
	const data = { name, type: 'FILESYSTEM' as const, share_type: input.shareType, create_ancestors: false, ...encryption, ...toParams(input.changes) };
	return writer.run(actor, 'pool.dataset.create', [data], `dataset ${name}${input.passphrase === null ? '' : ' (encrypted with a passphrase)'}`, input.passphrase === null ? [] : [input.passphrase]);
}

/** No options set: not recursive, not forced. */
export function deleteDataset(writer: Writer, actor: Actor, name: string) {
	return writer.run(actor, 'pool.dataset.delete', [name, { recursive: false, force: false }], `dataset ${name}`);
}
