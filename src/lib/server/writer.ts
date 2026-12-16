/**
 * The only way Remora changes anything on the NAS. Writes go through a second connection
 * that logs in with a scoped write key and may only call the named methods in
 * WRITE_METHODS. Every attempt is audited, including refused ones.
 *
 * Who may write is decided before this point (signed in, member of the admin group);
 * the writer refuses outright when sign-in is not configured, so there is no way to
 * write anonymously.
 *
 * Before each call it records a "requested" audit entry; if the audit log can't be
 * written, the change is refused. The outcome is recorded after the call.
 */
import type { Params, Result } from '../api/types.ts';
import { audit, auditStatus, AuditUnavailable, type AuditEntry } from './audit.ts';
import { rpc, type RpcClient } from './truenas/client.ts';
import { WRITE_METHODS, type WriteMethodName } from './truenas/allowlist.ts';
import { TrueNASError } from './truenas/connection.ts';

export interface Actor {
	id: string;
	name: string;
}

export type WriteAvailability = { enabled: true } | { enabled: false; reason: string };

/**
 * Replaces any of `secrets` in an error's text. TrueNAS's validation messages can echo what was sent, and a
 * password must not end up in the audit log or in the browser. Other errors pass through unchanged.
 */
export function scrubError(err: unknown, secrets: readonly string[]): unknown {
	const list = secrets.filter((s) => s.length > 0);
	if (!list.length || !(err instanceof Error)) return err;
	const scrub = (text: string) => list.reduce((t, s) => t.split(s).join('[hidden]'), text);
	if (scrub(err.message) === err.message && !(err instanceof TrueNASError && err.reason && scrub(err.reason) !== err.reason)) return err;
	if (err instanceof TrueNASError) {
		return new TrueNASError(err.method, { code: err.code, message: scrub(err.message), data: { ...(err.errname ? { errname: err.errname } : {}), reason: scrub(err.reason ?? err.message) } });
	}
	return new Error(scrub(err.message));
}

export class WriteRefused extends Error {
	override name = 'WriteRefused';
}

export interface WriterOptions {
	/** The write connection, or null when no write key is configured. */
	client: RpcClient | null;
	/** Whether sign-in is configured. Without it, writes are always refused. */
	authConfigured: boolean;
	/** Why there is no client, for the UI. */
	reason?: string;
	/** The id of the server this writer changes, put on every audit entry. Left out for the primary server. */
	server?: string;
}

/** Records an outcome. If the audit file fails here, the entry is still on stdout and in memory, and further changes are refused. */
function record(entry: Omit<AuditEntry, 'at'>): void {
	try {
		audit(entry);
	} catch (err) {
		if (!(err instanceof AuditUnavailable)) throw err;
	}
}

/** Jobs started by Remora whose outcome hasn't been seen yet; forgotten after this long. */
const JOB_WATCH_MS = 6 * 3600_000;

interface WatchedJob {
	base: { user: Actor; method: string; action: string; target: string; server?: string };
	at: number;
}

export class Writer {
	readonly #opts: WriterOptions;
	readonly #jobs = new Map<number, WatchedJob>();

	constructor(options: WriterOptions) {
		this.#opts = options;
		// TrueNAS shows a non-admin session only the jobs it started itself. After a reconnect the
		// new session can't see jobs the old one started, so their outcome is recorded as unknown.
		let connectedBefore = false;
		options.client?.on('ready', () => {
			if (connectedBefore) this.#loseWatchedJobs();
			connectedBefore = true;
		});
	}

	#loseWatchedJobs(): void {
		for (const [id, watched] of this.#jobs) {
			record({
				...watched.base,
				outcome: 'unknown',
				jobId: id,
				error: 'The write connection reconnected; TrueNAS no longer shows this job to Remora. Check it in the TrueNAS UI.'
			});
		}
		this.#jobs.clear();
	}

	get client(): RpcClient | null {
		return this.#opts.client;
	}

	availability(): WriteAvailability {
		if (!this.#opts.authConfigured) return { enabled: false, reason: 'Changes need sign-in, which is not configured.' };
		const log = auditStatus();
		if (log.error) return { enabled: false, reason: `Changes are paused because the audit log can't be written (${log.error}).` };
		const client = this.#opts.client;
		if (!client) return { enabled: false, reason: this.#opts.reason ?? 'No write key is configured.' };
		if (client.state !== 'ready') {
			const detail = client.lastError ? `: ${client.lastError.message}` : '';
			return { enabled: false, reason: `The write connection is ${client.state}${detail}` };
		}
		return { enabled: true };
	}

	/**
	 * Runs one write method. `target` describes the object for the audit log.
	 * For job methods the result is the job id; progress arrives through job events.
	 */
	async run<M extends WriteMethodName>(
		actor: Actor,
		method: M,
		params: Params<M>,
		target: string,
		/** Strings (passwords) that must never appear in the audit log or in a thrown error. */
		redact: readonly string[] = []
	): Promise<{ result: Result<M>; jobId?: number }> {
		const spec = WRITE_METHODS.get(method);
		if (!spec) throw new WriteRefused(`${method} is not a write method`);
		const base = { user: actor, method, action: spec.action, target, ...(this.#opts.server ? { server: this.#opts.server } : {}) };
		const available = this.availability();
		if (!available.enabled) {
			record({ ...base, outcome: 'refused', error: available.reason });
			throw new WriteRefused(available.reason);
		}
		try {
			audit({ ...base, outcome: 'requested' });
		} catch (err) {
			if (err instanceof AuditUnavailable) throw new WriteRefused(`Not changed: ${err.message}`);
			throw err;
		}
		try {
			const result = await rpc(this.#opts.client!, method, params, { timeoutMs: 120_000 });
			const jobId = spec.job && typeof result === 'number' ? result : undefined;
			record({ ...base, outcome: spec.job ? 'started' : 'ok', ...(jobId !== undefined ? { jobId } : {}) });
			if (jobId !== undefined) this.#jobs.set(jobId, { base, at: Date.now() });
			return { result, ...(jobId !== undefined ? { jobId } : {}) };
		} catch (raw) {
			const err = scrubError(raw, redact) as Error;
			record({ ...base, outcome: 'failed', error: err.message });
			throw err;
		}
	}

	/**
	 * Called for every job update the hub sees. When a job Remora started ends, its outcome
	 * is audited, so the log says whether an upgrade actually worked, not only that it began.
	 */
	observeJob(job: { id?: unknown; state?: unknown; error?: unknown }): void {
		const now = Date.now();
		for (const [id, watched] of this.#jobs) if (now - watched.at > JOB_WATCH_MS) this.#jobs.delete(id);
		const id = Number(job.id);
		const watched = this.#jobs.get(id);
		if (!watched) return;
		if (job.state === 'SUCCESS') record({ ...watched.base, outcome: 'ok', jobId: id });
		else if (job.state === 'FAILED' || job.state === 'ABORTED') {
			record({ ...watched.base, outcome: 'failed', jobId: id, error: typeof job.error === 'string' && job.error ? job.error : String(job.state) });
		} else return;
		this.#jobs.delete(id);
	}

	/**
	 * A job TrueNAS reports as finished can still say in its result that the work was not done (an unlock with a wrong passphrase ends
	 * SUCCESS with the dataset under `failed`). The caller read that result, so it records the truth and the job is no longer watched.
	 * If the job's own `ok` was audited first, this entry follows it and is the last word.
	 */
	settleJobFailed(actor: Actor, method: WriteMethodName, target: string, jobId: number, error: string): void {
		const spec = WRITE_METHODS.get(method);
		this.#jobs.delete(jobId);
		record({ user: actor, method, action: spec?.action ?? method, target, ...(this.#opts.server ? { server: this.#opts.server } : {}), outcome: 'failed', jobId, error });
	}

	/** Ids of started jobs whose outcome is still open (for tests and diagnostics). */
	watchedJobs(): number[] {
		return [...this.#jobs.keys()];
	}

	async stop(): Promise<void> {
		await this.#opts.client?.stop();
	}
}
