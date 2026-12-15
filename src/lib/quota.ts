/** User and group quotas on a filesystem: the rules the form and the server share. Pure. */

export const QUOTA_KINDS = ['USER', 'GROUP'] as const;
export type QuotaKind = (typeof QUOTA_KINDS)[number];

/** TrueNAS accepts any size; below this it is a mistake (an SMB client asking for no space gets 1 KiB on disk). */
export const MIN_QUOTA = 1024 ** 2;

export interface AccountQuotaRow {
	kind: QuotaKind;
	/** The uid or gid. */
	id: number;
	/** Null: the id belongs to no account on this server any more. */
	name: string | null;
	/** Bytes the user or group owns in this dataset. */
	used: number;
	/** Bytes allowed; null: no quota. */
	quota: number | null;
}

export function isQuotaKind(v: unknown): v is QuotaKind {
	return v === 'USER' || v === 'GROUP';
}

/**
 * What can be typed to pick a user or group: a uid or gid, or a name (directory names have spaces, backslashes and @, as `ADdomain users`).
 * Root is refused: a quota on it only ever blocks the box's own writes. Null when it is fine.
 */
export function quotaTargetProblem(kind: QuotaKind, text: string): string | null {
	const t = text.trim();
	if (!t) return `Pick a ${kind === 'USER' ? 'user' : 'group'}.`;
	if (t.length > 256 || /[\u0000-\u001f\u007f]/.test(t)) return 'That is not a name TrueNAS would know.';
	if (/^[0-9]+$/.test(t)) {
		const n = Number(t);
		if (!Number.isSafeInteger(n) || n > 4294967294) return `That is not a ${kind === 'USER' ? 'uid' : 'gid'}.`;
		if (n === 0) return 'Root has no quota: it would only block the server\'s own writes.';
		return null;
	}
	if (t.toLowerCase() === 'root') return 'Root has no quota: it would only block the server\'s own writes.';
	return null;
}

/** A quota in bytes the form or the request gave; a message when it can't be one. */
export function quotaSizeProblem(bytes: number): string | null {
	if (!Number.isSafeInteger(bytes) || bytes <= 0) return 'The quota must be a number of bytes.';
	if (bytes < MIN_QUOTA) return 'A quota under 1 MiB is a mistake: use at least 1 MiB (or remove the quota).';
	return null;
}

/** The rows worth showing first: those with a quota, then the largest users of the dataset. */
export function sortQuotaRows(rows: readonly AccountQuotaRow[]): AccountQuotaRow[] {
	return rows.toSorted((a, b) => (b.quota !== null ? 1 : 0) - (a.quota !== null ? 1 : 0) || b.used - a.used || (a.name ?? '').localeCompare(b.name ?? ''));
}

/** How full a quota is, 0-1+; null without a quota. */
export function quotaFill(row: Pick<AccountQuotaRow, 'used' | 'quota'>): number | null {
	return row.quota ? row.used / row.quota : null;
}
