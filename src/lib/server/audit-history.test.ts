import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { audit, auditHistory, closeAuditLog, openAuditLog, setAuditSink } from './audit.ts';

const line = (at: string, extra: object = {}) => JSON.stringify({ at, user: { id: 'u', name: 'Kim' }, method: 'm', action: 'a', target: 't', outcome: 'ok', ...extra });

describe('auditHistory', () => {
	let dir: string;
	let file: string;
	beforeEach(async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'remora-audit-'));
		file = path.join(dir, 'audit.jsonl');
		setAuditSink(() => {});
	});
	afterEach(async () => {
		closeAuditLog();
		setAuditSink((l) => console.log(l));
		await rm(dir, { recursive: true, force: true });
	});

	it('reads every rotated file and the current one, oldest first, skipping lines that do not parse', async () => {
		await writeFile(`${file}.2`, `${line('2026-01-01T00:00:00Z', { target: 'oldest' })}\n`);
		await writeFile(`${file}.1`, `${line('2026-02-01T00:00:00Z', { target: 'older' })}\nnot json\n{"at":1}\n`);
		await writeFile(file, `${line('2026-03-01T00:00:00Z', { target: 'newest' })}\n`);
		openAuditLog(file);
		expect([...auditHistory()].map((e) => e.target)).toEqual(['oldest', 'older', 'newest']);
	});

	it('includes what was written after it was opened', async () => {
		await writeFile(file, `${line('2026-03-01T00:00:00Z', { target: 'before' })}\n`);
		openAuditLog(file);
		audit({ user: { id: 'u', name: 'Kim' }, method: 'm', action: 'a', target: 'after', outcome: 'ok' });
		expect([...auditHistory()].map((e) => e.target)).toEqual(['before', 'after']);
	});

	it('goes beyond the few hundred entries the page keeps in memory', async () => {
		const many = Array.from({ length: 700 }, (_, i) => line(`2026-03-01T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`, { target: `e${i}` })).join('\n');
		await writeFile(file, `${many}\n`);
		openAuditLog(file);
		expect([...auditHistory()]).toHaveLength(700);
	});

	it('without a file it is what memory holds', () => {
		openAuditLog(file);
		closeAuditLog();
		audit({ user: { id: 'u', name: 'Kim' }, method: 'm', action: 'a', target: 'only', outcome: 'ok' });
		expect([...auditHistory()].map((e) => e.target)).toEqual(['only']);
	});
});
