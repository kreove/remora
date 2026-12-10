/**
 * Filtering the audit log and writing it out as CSV. Pure, so the Audit page (which filters the newest entries in the browser) and the
 * CSV export (which filters the whole log on the server) use exactly the same rules.
 */

/** What the filters need of an entry (an `AuditEntry` fits). */
export interface AuditRow {
	at: string;
	user: { id: string; name: string };
	method: string;
	action: string;
	target: string;
	outcome: string;
	server?: string | undefined;
	jobId?: number | undefined;
	error?: string | undefined;
}

export interface AuditFilter {
	/** Text that must appear in the user, action, object, outcome, method or server. */
	q?: string;
	/** A user id. */
	user?: string;
	/** A server id, or `-` for entries that name no server (the primary server's changes and Remora's own settings). */
	server?: string;
	outcome?: string;
	/** Epoch ms, inclusive. */
	from?: number;
	to?: number;
}

export const NO_SERVER = '-';
export const OUTCOMES = ['requested', 'started', 'ok', 'failed', 'refused', 'unknown'] as const;

const iso = (v: string | null): number | undefined => {
	if (!v) return undefined;
	const t = Date.parse(v);
	return Number.isFinite(t) ? t : undefined;
};

/** The filter from a query string (the export link): anything unusable is left out, never an error. */
export function parseAuditFilter(params: URLSearchParams): AuditFilter {
	const text = (k: string, max: number) => {
		const v = params.get(k)?.trim();
		return v ? v.slice(0, max) : undefined;
	};
	const f: AuditFilter = {};
	const q = text('q', 200);
	if (q) f.q = q;
	const user = text('user', 100);
	if (user) f.user = user;
	const server = text('server', 40);
	if (server) f.server = server;
	const outcome = text('outcome', 20);
	if (outcome && (OUTCOMES as readonly string[]).includes(outcome)) f.outcome = outcome;
	const from = iso(params.get('from'));
	if (from !== undefined) f.from = from;
	const to = iso(params.get('to'));
	if (to !== undefined) f.to = to;
	return f;
}

/** The filter as a query string (what the export link carries). */
export function auditFilterQuery(f: AuditFilter): string {
	const p = new URLSearchParams();
	if (f.q) p.set('q', f.q);
	if (f.user) p.set('user', f.user);
	if (f.server) p.set('server', f.server);
	if (f.outcome) p.set('outcome', f.outcome);
	if (f.from !== undefined) p.set('from', new Date(f.from).toISOString());
	if (f.to !== undefined) p.set('to', new Date(f.to).toISOString());
	return p.toString();
}

export function matchesAudit(e: AuditRow, f: AuditFilter): boolean {
	if (f.user && e.user.id !== f.user) return false;
	if (f.server === NO_SERVER ? e.server !== undefined : f.server && e.server !== f.server) return false;
	if (f.outcome && e.outcome !== f.outcome) return false;
	if (f.from !== undefined || f.to !== undefined) {
		const at = Date.parse(e.at);
		if (!Number.isFinite(at)) return false;
		if (f.from !== undefined && at < f.from) return false;
		if (f.to !== undefined && at > f.to) return false;
	}
	if (f.q) {
		const hay = `${e.user.name} ${e.action} ${e.target} ${e.outcome} ${e.method} ${e.server ?? ''} ${e.error ?? ''}`.toLowerCase();
		if (!hay.includes(f.q.toLowerCase())) return false;
	}
	return true;
}

/** A short description of a filter for the audit record of an export, e.g. "outcome failed, server file02". */
export function describeAuditFilter(f: AuditFilter): string {
	const parts: string[] = [];
	if (f.q) parts.push(`text "${f.q}"`);
	if (f.user) parts.push(`user ${f.user}`);
	if (f.server) parts.push(f.server === NO_SERVER ? 'no server' : `server ${f.server}`);
	if (f.outcome) parts.push(`outcome ${f.outcome}`);
	if (f.from !== undefined) parts.push(`from ${new Date(f.from).toISOString()}`);
	if (f.to !== undefined) parts.push(`to ${new Date(f.to).toISOString()}`);
	return parts.length ? parts.join(', ') : 'everything';
}

export const CSV_COLUMNS = ['Time (UTC)', 'User', 'User id', 'Server', 'Method', 'Action', 'Object', 'Outcome', 'Job', 'Error'] as const;

/**
 * One CSV cell. Quoted when it holds a comma, quote or line break. A cell that starts with = + - @ or a tab or return would be run as a
 * formula by a spreadsheet (and a user name or an object name is text from elsewhere), so it gets a leading apostrophe.
 */
export function csvCell(value: string | number | undefined | null): string {
	let s = value === undefined || value === null ? '' : String(value);
	if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
	return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvRow(cells: ReadonlyArray<string | number | undefined | null>): string {
	return `${cells.map(csvCell).join(',')}\r\n`;
}

export function auditCsvHeader(): string {
	return csvRow(CSV_COLUMNS);
}

export function auditCsvRow(e: AuditRow): string {
	return csvRow([e.at, e.user.name, e.user.id, e.server ?? '', e.method, e.action, e.target, e.outcome, e.jobId, e.error]);
}
