/**
 * Audit log of every change Remora makes. Each entry is written to stdout as one JSON line
 * (prefixed "[audit]", so it can be filtered from the pod log) and kept in memory for the UI.
 *
 * Entries say who did what to which object and how it ended. Call parameters are never
 * logged: they are not needed to tell what happened, and future methods may carry secrets.
 */

export interface AuditEntry {
	at: string;
	/** Stable user id (Entra object id) and display name. */
	user: { id: string; name: string };
	method: string;
	action: string;
	/** Human-readable object, e.g. "SMB share 'media' (id 4)". */
	target: string;
	outcome: 'started' | 'ok' | 'failed' | 'refused' | 'unknown';
	jobId?: number;
	error?: string;
}

const MAX_ENTRIES = 200;
const entries: AuditEntry[] = [];

export type AuditSink = (line: string) => void;
let sink: AuditSink = (line) => console.log(line);

/** For tests. */
export function setAuditSink(next: AuditSink): void {
	sink = next;
}

export function audit(entry: Omit<AuditEntry, 'at'>): AuditEntry {
	const full: AuditEntry = { at: new Date().toISOString(), ...entry };
	entries.push(full);
	if (entries.length > MAX_ENTRIES) entries.shift();
	sink(`[audit] ${JSON.stringify(full)}`);
	return full;
}

/** Newest first. */
export function recentAudit(limit = 50): AuditEntry[] {
	return entries.slice(-limit).reverse();
}
