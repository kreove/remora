/**
 * JSON-RPC 2.0 over WebSocket client for the TrueNAS middleware.
 *
 * - logs in with `auth.login_with_api_key` on every (re)connect
 * - reconnects with exponential backoff and re-subscribes to all events
 * - pins the server certificate by SHA-256 fingerprint, checked before the key is sent
 * - checks every outgoing call against an allowlist (read methods, or the named write methods)
 * - never logs the API key or call parameters
 */
import { EventEmitter } from 'node:events';
import type { TLSSocket } from 'node:tls';
import WebSocket from 'ws';
import { backoffDelay, type BackoffOptions } from './backoff.ts';
import type { TlsSettings } from './config.ts';
import { isReadMethod, MethodNotAllowed } from './allowlist.ts';

export type ConnectionState = 'idle' | 'connecting' | 'authenticating' | 'ready' | 'backoff' | 'stopped';

export type ConnectionErrorKind = 'auth' | 'tls' | 'network' | 'protocol';

export interface ConnectionError {
	kind: ConnectionErrorKind;
	message: string;
	at: number;
}

export interface Logger {
	debug(message: string): void;
	info(message: string): void;
	warn(message: string): void;
	error(message: string): void;
}

export const consoleLogger: Logger = {
	debug: () => {},
	info: (m) => console.log(`[truenas] ${m}`),
	warn: (m) => console.warn(`[truenas] ${m}`),
	error: (m) => console.error(`[truenas] ${m}`)
};

/** A `collection_update` notification, with `msg` normalized to lower case. */
export interface CollectionUpdate {
	msg: 'added' | 'changed' | 'removed' | (string & {});
	collection: string;
	id?: unknown;
	fields?: unknown;
	extra?: unknown;
}

export type UpdateHandler = (update: CollectionUpdate) => void;

export interface ConnectionOptions {
	/** Full endpoint URL, e.g. wss://file03/api/v25.10.5 */
	url: string;
	apiKey: string;
	tls?: TlsSettings;
	/** Allows ws:// URLs. Only for tests against a local fake server. */
	allowInsecureTransport?: boolean;
	/** Defaults to the read allowlist. The write connection passes isWriteMethod. */
	isMethodAllowed?: (method: string) => boolean;
	/** Which list isMethodAllowed enforces, for error messages. */
	allowlistName?: 'read' | 'write';
	callTimeoutMs?: number;
	/** TrueNAS rejects too many concurrent calls (-32000), so calls beyond this are queued. */
	maxInFlight?: number;
	heartbeatMs?: number;
	backoff?: BackoffOptions;
	logger?: Logger;
}

export class TrueNASError extends Error {
	override name = 'TrueNASError';
	readonly method: string;
	readonly code: number;
	readonly errname: string | undefined;
	readonly reason: string | undefined;
	constructor(method: string, error: { code: number; message?: string | null; data?: { errname?: string; reason?: string } }) {
		const reason = error.data?.reason ?? error.message ?? 'unknown error';
		super(`${method}: ${reason}`);
		this.method = method;
		this.code = error.code;
		this.errname = error.data?.errname;
		this.reason = error.data?.reason;
	}
}

export class ConnectionClosedError extends Error {
	override name = 'ConnectionClosedError';
}

export class CallTimeoutError extends Error {
	override name = 'CallTimeoutError';
}

interface Pending {
	method: string;
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
	timer: ReturnType<typeof setTimeout>;
}

interface Subscription {
	handlers: Set<UpdateHandler>;
	upstreamId: string | null;
	subscribing: boolean;
}

/** Connection stays "stable" this long before the backoff counter resets. */
const STABLE_AFTER_MS = 15_000;

export interface ConnectionEvents {
	state: [state: ConnectionState];
	ready: [];
	problem: [error: ConnectionError];
}

export class TrueNASConnection extends EventEmitter<ConnectionEvents> {
	#opts: Required<Omit<ConnectionOptions, 'tls' | 'backoff'>> & Pick<ConnectionOptions, 'tls' | 'backoff'>;
	#ws: WebSocket | null = null;
	#state: ConnectionState = 'idle';
	#lastError: ConnectionError | null = null;
	#certificateExpiresAt: number | null = null;
	#certificateFingerprint: string | null = null;
	#nextId = 1;
	#pending = new Map<number, Pending>();
	#inFlight = 0;
	#waiting: Array<() => void> = [];
	#subs = new Map<string, Subscription>();
	#attempt = 0;
	#readySince = 0;
	#reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	#heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	#awaitingPong = false;

	constructor(options: ConnectionOptions) {
		super();
		const url = new URL(options.url);
		if (url.protocol !== 'wss:' && !(options.allowInsecureTransport && url.protocol === 'ws:')) {
			throw new Error(`Refusing to connect to ${url.protocol}// - TrueNAS revokes API keys sent without TLS`);
		}
		this.#opts = {
			isMethodAllowed: isReadMethod,
			allowlistName: 'read',
			callTimeoutMs: 30_000,
			maxInFlight: 16,
			heartbeatMs: 30_000,
			logger: consoleLogger,
			allowInsecureTransport: false,
			...options
		};
	}

	get state(): ConnectionState {
		return this.#state;
	}

	/** When the certificate the box presented expires (epoch ms), once seen. */
	get certificate(): { expiresAt: number | null; pinned: boolean; /** SHA-1 fingerprint of the certificate the box presented (TrueNAS lists certificates by that one). */ fingerprint: string | null } {
		return { expiresAt: this.#certificateExpiresAt, pinned: !!this.#opts.tls?.fingerprint256, fingerprint: this.#certificateFingerprint };
	}

	get lastError(): ConnectionError | null {
		return this.#lastError;
	}

	/** Starts connecting; reconnects automatically until `stop()`. */
	start(): void {
		if (this.#state !== 'idle' && this.#state !== 'stopped') return;
		this.#connect();
	}

	async stop(): Promise<void> {
		this.#setState('stopped');
		if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer);
		this.#reconnectTimer = null;
		const ws = this.#ws;
		if (ws && ws.readyState !== WebSocket.CLOSED) {
			await new Promise<void>((resolve) => {
				ws.once('close', () => resolve());
				ws.close(1000);
				setTimeout(() => {
					ws.terminate();
					resolve();
				}, 2000).unref();
			});
		}
		this.#teardown(new ConnectionClosedError('Connection stopped'));
		for (const wake of this.#waiting.splice(0)) wake();
	}

	/** Resolves once logged in. Rejects after `timeoutMs`. */
	waitUntilReady(timeoutMs = this.#opts.callTimeoutMs): Promise<void> {
		if (this.#state === 'ready') return Promise.resolve();
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.off('ready', onReady);
				const detail = this.#lastError ? ` (last error: ${this.#lastError.message})` : '';
				reject(new CallTimeoutError(`TrueNAS connection not ready after ${timeoutMs} ms${detail}`));
			}, timeoutMs);
			const onReady = () => {
				clearTimeout(timer);
				resolve();
			};
			this.once('ready', onReady);
		});
	}

	/**
	 * Calls a middleware method. Waits for the connection to be ready (up to the call timeout)
	 * and for a free concurrency slot.
	 */
	async call<R = unknown>(method: string, params: unknown[] = [], options: { timeoutMs?: number } = {}): Promise<R> {
		if (!this.#opts.isMethodAllowed(method)) throw new MethodNotAllowed(method, this.#opts.allowlistName);
		const timeoutMs = options.timeoutMs ?? this.#opts.callTimeoutMs;
		const deadline = Date.now() + timeoutMs;
		if (this.#state === 'stopped') throw new ConnectionClosedError('Connection stopped');
		if (this.#state !== 'ready') await this.waitUntilReady(timeoutMs);
		await this.#acquireSlot(deadline, method);
		try {
			return (await this.#send(method, params, Math.max(1, deadline - Date.now()))) as R;
		} finally {
			this.#releaseSlot();
		}
	}

	/**
	 * Subscribes to a middleware event (e.g. "alert.list", "core.get_jobs", "reporting.realtime").
	 * Several local handlers share one upstream subscription, which is restored after reconnects.
	 */
	subscribe(event: string, handler: UpdateHandler): () => void {
		let sub = this.#subs.get(event);
		if (!sub) {
			sub = { handlers: new Set(), upstreamId: null, subscribing: false };
			this.#subs.set(event, sub);
		}
		sub.handlers.add(handler);
		if (this.#state === 'ready') void this.#subscribeUpstream(event, sub);
		return () => {
			const current = this.#subs.get(event);
			if (!current) return;
			current.handlers.delete(handler);
			if (current.handlers.size > 0) return;
			this.#subs.delete(event);
			if (current.upstreamId && this.#state === 'ready') {
				this.call('core.unsubscribe', [current.upstreamId]).catch(() => {});
			}
		};
	}

	// --- internals -------------------------------------------------------------------------

	#setState(state: ConnectionState): void {
		if (this.#state === state) return;
		if (this.#state === 'stopped' && state !== 'stopped') return;
		this.#state = state;
		this.emit('state', state);
	}

	#recordError(kind: ConnectionErrorKind, message: string): void {
		this.#lastError = { kind, message, at: Date.now() };
		this.#opts.logger.warn(`${kind} error: ${message}`);
		this.emit('problem', this.#lastError);
	}

	#connect(): void {
		this.#setState('connecting');
		const { url, tls } = this.#opts;
		const pinned = tls?.fingerprint256;
		const verifyChain = !pinned && !tls?.insecure;
		const ws = new WebSocket(url, {
			handshakeTimeout: 10_000,
			rejectUnauthorized: verifyChain,
			maxPayload: 256 * 1024 * 1024
		});
		this.#ws = ws;
		let tlsVerified = !pinned;

		ws.on('upgrade', (res) => {
			const socket = res.socket as TLSSocket;
			const peer = typeof socket.getPeerCertificate === 'function' ? socket.getPeerCertificate() : undefined;
			const validTo = peer?.valid_to ? Date.parse(peer.valid_to) : NaN;
			if (Number.isFinite(validTo)) this.#certificateExpiresAt = validTo;
			if (typeof peer?.fingerprint === 'string') this.#certificateFingerprint = peer.fingerprint;
			if (!pinned) return;
			const actual = peer?.fingerprint256;
			if (actual?.toUpperCase() === pinned) {
				tlsVerified = true;
			} else {
				this.#recordError('tls', `certificate fingerprint ${actual ?? '(none)'} does not match TRUENAS_TLS_FINGERPRINT`);
				ws.terminate();
			}
		});

		ws.on('open', () => {
			if (ws !== this.#ws) return;
			if (!tlsVerified) {
				// Never send the key unless the pinned certificate was seen.
				ws.terminate();
				return;
			}
			void this.#login(ws);
		});

		ws.on('message', (data) => this.#onMessage(data));
		ws.on('pong', () => {
			this.#awaitingPong = false;
		});
		ws.on('error', (err) => {
			if (ws !== this.#ws) return;
			if (/Unexpected server response: 404/.test(err.message)) {
				const path = new URL(this.#opts.url).pathname;
				this.#recordError('protocol', `${path} does not exist on this box; is the pinned API version available? (${err.message})`);
				return;
			}
			const tlsError = /certificate|self[- ]signed|CERT_|SSL/i.test(err.message);
			this.#recordError(tlsError ? 'tls' : 'network', err.message);
		});
		ws.on('close', (code) => {
			if (ws !== this.#ws) return;
			this.#onClose(code);
		});
	}

	async #login(ws: WebSocket): Promise<void> {
		this.#setState('authenticating');
		try {
			const ok = await this.#send('auth.login_with_api_key', [this.#opts.apiKey], this.#opts.callTimeoutMs);
			if (ok !== true) {
				this.#recordError('auth', 'API key was rejected (auth.login_with_api_key returned false)');
				this.#attempt = Math.max(this.#attempt, 10); // back off hard on bad credentials
				ws.close(4001);
				return;
			}
		} catch (err) {
			if (ws !== this.#ws) return;
			this.#recordError('auth', `login failed: ${(err as Error).message}`);
			this.#attempt = Math.max(this.#attempt, 10);
			ws.close(4001);
			return;
		}
		if (ws !== this.#ws) return;
		this.#readySince = Date.now();
		this.#lastError = null;
		this.#startHeartbeat(ws);
		this.#setState('ready');
		this.#opts.logger.info(`connected to ${new URL(this.#opts.url).host}`);
		for (const [event, sub] of this.#subs) void this.#subscribeUpstream(event, sub);
		this.emit('ready');
		// Calls queued while disconnected re-check for a free slot.
		for (const wake of this.#waiting.splice(0)) wake();
	}

	#startHeartbeat(ws: WebSocket): void {
		this.#stopHeartbeat();
		this.#awaitingPong = false;
		this.#heartbeatTimer = setInterval(() => {
			if (this.#awaitingPong) {
				this.#recordError('network', 'no pong from server, reconnecting');
				ws.terminate();
				return;
			}
			this.#awaitingPong = true;
			ws.ping();
		}, this.#opts.heartbeatMs);
		this.#heartbeatTimer.unref?.();
	}

	#stopHeartbeat(): void {
		if (this.#heartbeatTimer) clearInterval(this.#heartbeatTimer);
		this.#heartbeatTimer = null;
	}

	#onClose(code: number): void {
		this.#stopHeartbeat();
		this.#teardown(new ConnectionClosedError(`Connection closed (code ${code})`));
		if (this.#state === 'stopped') return;
		if (this.#readySince && Date.now() - this.#readySince >= STABLE_AFTER_MS) this.#attempt = 0;
		this.#readySince = 0;
		const delay = backoffDelay(this.#attempt++, this.#opts.backoff);
		this.#opts.logger.info(`disconnected (code ${code}), retrying in ${delay} ms`);
		this.#setState('backoff');
		this.#reconnectTimer = setTimeout(() => {
			this.#reconnectTimer = null;
			if (this.#state !== 'stopped') this.#connect();
		}, delay);
	}

	/** Rejects in-flight calls and forgets upstream subscription ids (they die with the socket). */
	#teardown(reason: Error): void {
		for (const [id, p] of this.#pending) {
			clearTimeout(p.timer);
			p.reject(reason);
			this.#pending.delete(id);
		}
		for (const sub of this.#subs.values()) {
			sub.upstreamId = null;
			sub.subscribing = false;
		}
	}

	#send(method: string, params: unknown[], timeoutMs: number): Promise<unknown> {
		const ws = this.#ws;
		if (!ws || ws.readyState !== WebSocket.OPEN) {
			return Promise.reject(new ConnectionClosedError('Not connected'));
		}
		const id = this.#nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#pending.delete(id);
				reject(new CallTimeoutError(`${method} timed out after ${timeoutMs} ms`));
			}, timeoutMs);
			this.#pending.set(id, { method, resolve, reject, timer });
			ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }), (err) => {
				if (!err) return;
				clearTimeout(timer);
				this.#pending.delete(id);
				reject(new ConnectionClosedError(`Send failed for ${method}`));
			});
		});
	}

	#onMessage(data: WebSocket.RawData): void {
		let msg: {
			id?: number | string | null;
			result?: unknown;
			error?: { code: number; message?: string | null; data?: { errname?: string; reason?: string } };
			method?: string;
			params?: Record<string, unknown>;
		};
		try {
			msg = JSON.parse(data.toString());
		} catch {
			this.#recordError('protocol', 'received a message that is not JSON');
			return;
		}

		if (msg.id !== undefined && msg.id !== null && ('result' in msg || 'error' in msg)) {
			const pending = this.#pending.get(Number(msg.id));
			if (!pending) return;
			this.#pending.delete(Number(msg.id));
			clearTimeout(pending.timer);
			if (msg.error) pending.reject(new TrueNASError(pending.method, msg.error));
			else pending.resolve(msg.result);
			return;
		}

		if (msg.method === 'collection_update' && msg.params) {
			const params = msg.params as unknown as CollectionUpdate & { event?: string };
			const update: CollectionUpdate = {
				...params,
				msg: String(params.msg ?? params.event ?? '').toLowerCase()
			};
			const sub = this.#subs.get(update.collection);
			if (!sub) return;
			for (const handler of sub.handlers) {
				try {
					handler(update);
				} catch (err) {
					this.#opts.logger.error(`handler for ${update.collection} threw: ${(err as Error).message}`);
				}
			}
			return;
		}

		if (msg.method === 'notify_unsubscribed' && msg.params) {
			const collection = String(msg.params.collection ?? '');
			const sub = this.#subs.get(collection);
			if (!sub) return;
			this.#opts.logger.warn(`server ended subscription to ${collection}, resubscribing`);
			sub.upstreamId = null;
			setTimeout(() => {
				if (this.#state === 'ready' && this.#subs.get(collection) === sub) void this.#subscribeUpstream(collection, sub);
			}, 5_000).unref?.();
		}
	}

	async #subscribeUpstream(event: string, sub: Subscription): Promise<void> {
		if (sub.upstreamId || sub.subscribing) return;
		sub.subscribing = true;
		try {
			const id = await this.call<string>('core.subscribe', [event]);
			if (this.#subs.get(event) !== sub) {
				// Unsubscribed locally while the call was in flight.
				this.call('core.unsubscribe', [id]).catch(() => {});
				return;
			}
			sub.upstreamId = id;
		} catch (err) {
			this.#opts.logger.warn(`subscribe to ${event} failed: ${(err as Error).message}`);
		} finally {
			sub.subscribing = false;
		}
	}

	async #acquireSlot(deadline: number, method: string): Promise<void> {
		while (this.#inFlight >= this.#opts.maxInFlight || this.#state !== 'ready') {
			if (this.#state === 'stopped') throw new ConnectionClosedError('Connection stopped');
			const remaining = deadline - Date.now();
			if (remaining <= 0) throw new CallTimeoutError(`${method} timed out waiting for a free slot`);
			await new Promise<void>((resolve) => {
				const timer = setTimeout(() => {
					this.#waiting = this.#waiting.filter((w) => w !== wake);
					resolve();
				}, remaining);
				const wake = () => {
					clearTimeout(timer);
					resolve();
				};
				this.#waiting.push(wake);
			});
		}
		this.#inFlight++;
	}

	#releaseSlot(): void {
		this.#inFlight--;
		this.#pump();
	}

	#pump(): void {
		const wake = this.#waiting.shift();
		wake?.();
	}
}
