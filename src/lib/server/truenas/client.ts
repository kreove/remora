import type { EventEmitter } from 'node:events';
import type { Method, Params, Result } from '../../api/types.ts';
import type { ConnectionError, ConnectionEvents, ConnectionState, UpdateHandler } from './connection.ts';

/** What the rest of the server needs from a TrueNAS connection; implemented by the live connection and the fixture player. */
export interface RpcClient extends EventEmitter<ConnectionEvents> {
	readonly state: ConnectionState;
	readonly lastError: ConnectionError | null;
	/** The box's certificate expiry (epoch ms) and whether it is pinned; absent for recorded fixtures. */
	readonly certificate?: { expiresAt: number | null; pinned: boolean; fingerprint?: string | null };
	start(): void;
	stop(): Promise<void>;
	call<R = unknown>(method: string, params?: unknown[], options?: { timeoutMs?: number }): Promise<R>;
	subscribe(event: string, handler: UpdateHandler): () => void;
}

/** A call checked against the generated API types. */
export function rpc<M extends Method>(
	client: RpcClient,
	method: M,
	params: Params<M>,
	options?: { timeoutMs?: number }
): Promise<Result<M>> {
	return client.call<Result<M>>(method, params as unknown[], options);
}
