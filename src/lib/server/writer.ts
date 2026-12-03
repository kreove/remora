/**
 * The only way Remora changes anything on the NAS. Writes go through a second connection
 * that logs in with a scoped write key and may only call the named methods in
 * WRITE_METHODS. Every attempt is audited, including refused ones.
 *
 * Who may write is decided before this point (signed in, member of the admin group);
 * the writer refuses outright when sign-in is not configured, so there is no way to
 * write anonymously.
 */
import type { Params, Result } from '../api/types.ts';
import { audit } from './audit.ts';
import { rpc, type RpcClient } from './truenas/client.ts';
import { WRITE_METHODS, type WriteMethodName } from './truenas/allowlist.ts';

export interface Actor {
	id: string;
	name: string;
}

export type WriteAvailability = { enabled: true } | { enabled: false; reason: string };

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
}

export class Writer {
	readonly #opts: WriterOptions;

	constructor(options: WriterOptions) {
		this.#opts = options;
	}

	get client(): RpcClient | null {
		return this.#opts.client;
	}

	availability(): WriteAvailability {
		if (!this.#opts.authConfigured) return { enabled: false, reason: 'Changes need sign-in, which is not configured.' };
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
		target: string
	): Promise<{ result: Result<M>; jobId?: number }> {
		const spec = WRITE_METHODS.get(method);
		if (!spec) throw new WriteRefused(`${method} is not a write method`);
		const base = { user: actor, method, action: spec.action, target };
		const available = this.availability();
		if (!available.enabled) {
			audit({ ...base, outcome: 'refused', error: available.reason });
			throw new WriteRefused(available.reason);
		}
		try {
			const result = await rpc(this.#opts.client!, method, params, { timeoutMs: 120_000 });
			const jobId = spec.job && typeof result === 'number' ? result : undefined;
			audit({ ...base, outcome: spec.job ? 'started' : 'ok', ...(jobId !== undefined ? { jobId } : {}) });
			return { result, ...(jobId !== undefined ? { jobId } : {}) };
		} catch (err) {
			audit({ ...base, outcome: 'failed', error: (err as Error).message });
			throw err;
		}
	}

	async stop(): Promise<void> {
		await this.#opts.client?.stop();
	}
}
