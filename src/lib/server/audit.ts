/**
 * Audit log of every change Remora makes. Each entry is one JSON line, written to stdout
 * (prefixed "[audit]", so it can be filtered from the pod log), kept in memory for the Audit
 * page, and, when REMORA_AUDIT_FILE is set, appended to that file on a persistent volume so
 * it survives restarts and deploys.
 *
 * The file is written synchronously and flushed to disk after every entry: changes are rare,
 * and an entry that only reached a buffer is lost in a crash. The writer records a
 * "requested" entry before every change and refuses the change if that fails, so no change
 * happens without a durable record.
 *
 * Entries say who did what to which object and how it ended. Call parameters are never
 * logged: they are not needed to tell what happened, and future methods may carry secrets.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, statfsSync, accessSync, constants, writeSync } from 'node:fs';
import { dirname } from 'node:path';

export interface AuditEntry {
	at: string;
	/** Stable user id (Entra object id) and display name. */
	user: { id: string; name: string };
	method: string;
	/** The id of the TrueNAS server the change was made on; left out for the primary server and for Remora's own settings. */
	server?: string;
	action: string;
	/** Human-readable object, e.g. "SMB share 'media' (id 4)". */
	target: string;
	/** "requested" is written before the call; one of the others follows it. */
	outcome: 'requested' | 'started' | 'ok' | 'failed' | 'refused' | 'unknown';
	jobId?: number;
	error?: string;
}

/** The audit file could not be written. */
export class AuditUnavailable extends Error {
	override name = 'AuditUnavailable';
}

const MAX_ENTRIES = 500;
/** Free space below which the audit file counts as unwritable. */
const MIN_FREE_BYTES = 1024 ** 2;
const PROBE_INTERVAL_MS = 10_000;

export interface AuditFileOptions {
	/** Start a new file when the current one would grow past this. */
	maxBytes?: number;
	/** Rotated files kept (audit.jsonl.1 … .N); older ones are deleted. */
	keep?: number;
}

interface AuditFile {
	path: string;
	maxBytes: number;
	keep: number;
	fd: number | null;
	size: number;
	error: string | null;
	probedAt: number;
}

const entries: AuditEntry[] = [];
let file: AuditFile | null = null;

export type AuditSink = (line: string) => void;
let sink: AuditSink = (line) => console.log(line);

/** For tests. */
export function setAuditSink(next: AuditSink): void {
	sink = next;
}

/**
 * Starts writing to `path` (creating its directory), after loading the newest entries from
 * it and its rotated predecessor. A failure here is not thrown: it is reported by
 * auditStatus(), and the writer refuses changes until the file can be written.
 */
export function openAuditLog(path: string, options: AuditFileOptions = {}): void {
	closeAuditLog();
	entries.length = 0;
	file = { path, maxBytes: options.maxBytes ?? 10 * 1024 ** 2, keep: options.keep ?? 10, fd: null, size: 0, error: null, probedAt: 0 };
	try {
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		loadEntries(path);
		openFd(file);
	} catch (err) {
		fail(file, err);
	}
}

/** Stops writing to the file (for tests and dev-server reloads). */
export function closeAuditLog(): void {
	if (file?.fd != null) {
		try {
			closeSync(file.fd);
		} catch {
			// already closed
		}
	}
	file = null;
}

export interface AuditStatus {
	/** True when entries go to a file that survives restarts. */
	durable: boolean;
	path: string | null;
	/** Why the file can't be written; changes are refused while this is set. */
	error: string | null;
}

/** Re-checks a failed file now and then (directory writable, some space free), so it recovers without a restart. */
export function auditStatus(now = Date.now()): AuditStatus {
	if (!file) return { durable: false, path: null, error: null };
	if (file.error && now - file.probedAt >= PROBE_INTERVAL_MS) {
		file.probedAt = now;
		try {
			const dir = dirname(file.path);
			accessSync(dir, constants.W_OK);
			const fs = statfsSync(dir);
			if (fs.bavail * fs.bsize < MIN_FREE_BYTES) throw new Error('less than 1 MiB free');
			openFd(file);
			file.error = null;
		} catch (err) {
			file.error = describe(err);
		}
	}
	return { durable: true, path: file.path, error: file.error };
}

/**
 * Records an entry. Throws AuditUnavailable when an audit file is configured and the entry
 * could not be written to it (the entry still goes to stdout and memory).
 */
export function audit(entry: Omit<AuditEntry, 'at'>): AuditEntry {
	const full: AuditEntry = { at: new Date().toISOString(), ...entry };
	const line = JSON.stringify(full);
	entries.push(full);
	if (entries.length > MAX_ENTRIES) entries.shift();
	sink(`[audit] ${line}`);
	if (file) {
		try {
			if (file.error) throw new Error(file.error);
			append(file, `${line}\n`);
		} catch (err) {
			fail(file, err);
			sink(`[audit] could not write ${file.path}: ${file.error}`);
			throw new AuditUnavailable(`The audit log ${file.path} cannot be written: ${file.error}`);
		}
	}
	return full;
}

/** Newest first. */
export function recentAudit(limit = 50): AuditEntry[] {
	return entries.slice(-limit).reverse();
}

// --- file handling -----------------------------------------------------------------------------

function describe(err: unknown): string {
	const e = err as NodeJS.ErrnoException;
	return e.code ? `${e.code}: ${e.message}` : String(e.message ?? err);
}

function fail(f: AuditFile, err: unknown): void {
	f.error = describe(err);
	f.probedAt = Date.now();
	if (f.fd !== null) {
		try {
			closeSync(f.fd);
		} catch {
			// ignore
		}
		f.fd = null;
	}
}

function openFd(f: AuditFile): void {
	if (f.fd !== null) return;
	f.fd = openSync(f.path, 'a', 0o600);
	f.size = statSync(f.path).size;
}

function append(f: AuditFile, line: string): void {
	const bytes = Buffer.byteLength(line);
	if (f.size > 0 && f.size + bytes > f.maxBytes) rotate(f);
	openFd(f);
	writeSync(f.fd!, line);
	fsyncSync(f.fd!);
	f.size += bytes;
}

/** audit.jsonl -> audit.jsonl.1 -> … -> audit.jsonl.<keep>, dropping the oldest. */
function rotate(f: AuditFile): void {
	if (f.fd !== null) closeSync(f.fd);
	f.fd = null;
	rmSync(`${f.path}.${f.keep}`, { force: true });
	for (let i = f.keep - 1; i >= 1; i--) {
		if (existsSync(`${f.path}.${i}`)) renameSync(`${f.path}.${i}`, `${f.path}.${i + 1}`);
	}
	renameSync(f.path, `${f.path}.1`);
	f.size = 0;
}

/** The entries of one audit file, oldest first; skips lines that don't parse (e.g. one cut short by a crash). */
function parseFile(p: string): AuditEntry[] {
	if (!existsSync(p)) return [];
	return readFileSync(p, 'utf8')
		.split('\n')
		.flatMap((l) => {
			if (!l.trim()) return [];
			try {
				const e = JSON.parse(l) as AuditEntry;
				return e && typeof e.at === 'string' && typeof e.method === 'string' && e.user && typeof e.user === 'object' ? [e] : [];
			} catch {
				return [];
			}
		});
}

/** Fills memory with the newest entries. */
function loadEntries(path: string): void {
	let loaded = parseFile(path);
	if (loaded.length < MAX_ENTRIES) loaded = [...parseFile(`${path}.1`), ...loaded];
	entries.push(...loaded.slice(-MAX_ENTRIES));
}

/**
 * Every entry Remora still has, oldest first: the rotated files (audit.jsonl.10 … .1) and then the current one, one file at a time so a
 * long log is never held in memory whole. Without a file (memory only) it is what memory holds.
 */
export function* auditHistory(): Generator<AuditEntry> {
	if (!file) {
		yield* entries;
		return;
	}
	for (let i = file.keep; i >= 1; i--) yield* parseFile(`${file.path}.${i}`);
	yield* parseFile(file.path);
}
