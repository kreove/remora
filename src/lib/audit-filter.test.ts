import { describe, expect, it } from 'vitest';
import { auditCsvHeader, auditCsvRow, auditFilterQuery, csvCell, describeAuditFilter, matchesAudit, NO_SERVER, parseAuditFilter, type AuditRow } from './audit-filter.ts';

const row = (o: Partial<AuditRow> = {}): AuditRow => ({ at: '2026-12-08T07:44:48.000Z', user: { id: 'u1', name: 'Kim' }, method: 'api_key.create', action: 'create API key', target: 'API key for remora-reader on file02', outcome: 'ok', ...o });

describe('matchesAudit', () => {
	it('matches everything with no filter', () => {
		expect(matchesAudit(row(), {})).toBe(true);
	});
	it('filters by user id, outcome and text (also in the error)', () => {
		expect(matchesAudit(row(), { user: 'u1' })).toBe(true);
		expect(matchesAudit(row(), { user: 'u2' })).toBe(false);
		expect(matchesAudit(row({ outcome: 'failed', error: 'name must be unique' }), { outcome: 'failed', q: 'MUST BE UNIQUE' })).toBe(true);
		expect(matchesAudit(row(), { outcome: 'failed' })).toBe(false);
		expect(matchesAudit(row(), { q: 'remora-reader' })).toBe(true);
		expect(matchesAudit(row(), { q: 'nothing like it' })).toBe(false);
	});
	it('filters by server, with "-" for entries that name none', () => {
		expect(matchesAudit(row({ server: 'file02' }), { server: 'file02' })).toBe(true);
		expect(matchesAudit(row({ server: 'file02' }), { server: 'other' })).toBe(false);
		expect(matchesAudit(row(), { server: NO_SERVER })).toBe(true);
		expect(matchesAudit(row({ server: 'file02' }), { server: NO_SERVER })).toBe(false);
		expect(matchesAudit(row(), { server: 'file02' })).toBe(false);
	});
	it('filters by time, both ends included', () => {
		const t = Date.parse('2026-12-08T07:44:48.000Z');
		expect(matchesAudit(row(), { from: t, to: t })).toBe(true);
		expect(matchesAudit(row(), { from: t + 1 })).toBe(false);
		expect(matchesAudit(row(), { to: t - 1 })).toBe(false);
		expect(matchesAudit(row({ at: 'garbage' }), { from: 0 })).toBe(false);
	});
});

describe('parseAuditFilter and auditFilterQuery', () => {
	it('reads the query string, dropping anything unusable', () => {
		const f = parseAuditFilter(new URLSearchParams('q= disk &user=u1&server=file02&outcome=failed&from=2026-12-01T00:00:00.000Z&to=nonsense'));
		expect(f).toEqual({ q: 'disk', user: 'u1', server: 'file02', outcome: 'failed', from: Date.parse('2026-12-01T00:00:00.000Z') });
		expect(parseAuditFilter(new URLSearchParams('outcome=banana&q='))).toEqual({});
		expect(parseAuditFilter(new URLSearchParams(`q=${'x'.repeat(500)}`)).q).toHaveLength(200);
	});
	it('round-trips', () => {
		const f = { q: 'a b', user: 'u1', server: NO_SERVER, outcome: 'ok', from: Date.parse('2026-12-01T10:00:00Z'), to: Date.parse('2026-12-02T10:00:00Z') };
		expect(parseAuditFilter(new URLSearchParams(auditFilterQuery(f)))).toEqual(f);
		expect(auditFilterQuery({})).toBe('');
	});
	it('describes a filter in words', () => {
		expect(describeAuditFilter({})).toBe('everything');
		expect(describeAuditFilter({ outcome: 'failed', server: 'file02' })).toBe('server file02, outcome failed');
		expect(describeAuditFilter({ server: NO_SERVER })).toBe('no server');
	});
});

describe('CSV', () => {
	it('quotes what needs it and doubles quotes', () => {
		expect(csvCell('plain')).toBe('plain');
		expect(csvCell('a,b')).toBe('"a,b"');
		expect(csvCell('say "hi"')).toBe('"say ""hi"""');
		expect(csvCell('two\nlines')).toBe('"two\nlines"');
		expect(csvCell(undefined)).toBe('');
		expect(csvCell(42)).toBe('42');
	});
	it('stops a spreadsheet running text from elsewhere as a formula', () => {
		for (const bad of ['=1+1', '+cmd', '-2', '@SUM(A1)', '\tx', '\rx']) expect(csvCell(bad).replace(/^"/, '')).toMatch(/^'/);
		expect(csvCell('=HYPERLINK("http://x","y")')).toBe('"\'=HYPERLINK(""http://x"",""y"")"');
		expect(csvCell('a=b')).toBe('a=b');
	});
	it('writes a header and one row per entry, CRLF-terminated, with the server and job when present', () => {
		expect(auditCsvHeader()).toBe('Time (UTC),User,User id,Server,Method,Action,Object,Outcome,Job,Error\r\n');
		expect(auditCsvRow(row({ server: 'file02', jobId: 7, error: 'a, b' }))).toBe('2026-12-08T07:44:48.000Z,Kim,u1,file02,api_key.create,create API key,API key for remora-reader on file02,ok,7,"a, b"\r\n');
		expect(auditCsvRow(row())).toBe('2026-12-08T07:44:48.000Z,Kim,u1,,api_key.create,create API key,API key for remora-reader on file02,ok,,\r\n');
	});
});
