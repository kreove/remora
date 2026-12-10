/**
 * GET /api/audit/export?q=&user=&server=&outcome=&from=&to=   admins only
 * The audit log as a CSV file: every entry Remora still has (the rotated files too, not only the newest ones the Audit page shows), the
 * ones that match the filters, oldest first. Streamed file by file, so a long log is not held in memory. Looking at the log is not a
 * change, but who took a copy is worth knowing, so each export is recorded (the filter it used, never the contents).
 */
import { requireAdmin } from '#lib/server/auth/require.ts';
import { audit, auditHistory } from '#lib/server/audit.ts';
import { auditCsvHeader, auditCsvRow, describeAuditFilter, matchesAudit, parseAuditFilter } from '#lib/audit-filter.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = (event) => {
	const actor = requireAdmin(event);
	const filter = parseAuditFilter(event.url.searchParams);
	try {
		audit({ user: actor, method: 'remora.audit', action: 'export audit log', target: `audit log as CSV (${describeAuditFilter(filter)})`, outcome: 'ok' });
	} catch {
		// an export reads and changes nothing: a log that cannot be written must not stop it
	}
	const encoder = new TextEncoder();
	const history = auditHistory();
	let first = true;
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			let chunk = first ? `\uFEFF${auditCsvHeader()}` : '';
			first = false;
			let rows = 0;
			// a few hundred rows a pull
			for (const e of history) {
				if (!matchesAudit(e, filter)) continue;
				chunk += auditCsvRow(e);
				if (++rows >= 500) break;
			}
			if (chunk) controller.enqueue(encoder.encode(chunk));
			if (rows < 500) controller.close();
		}
	});
	const day = new Date().toISOString().slice(0, 10);
	return new Response(body, {
		headers: {
			'content-type': 'text/csv; charset=utf-8',
			'content-disposition': `attachment; filename="remora-audit-${day}.csv"`,
			'cache-control': 'no-store'
		}
	});
};
