/**
 * A one-shot session on a TrueNAS server, logged in with an administrator's user name and password, for setting Remora up on a new
 * server (see `server-setup.ts`). It is deliberately not the long-lived `TrueNASConnection`:
 *
 * - **No reconnecting, no retries.** A wrong password is tried once; trying again by itself could lock the administrator's account.
 * - **The certificate is checked before the password is sent**: pinned by fingerprint, or verified against the trusted authorities.
 *   There is no way to switch that off here.
 * - **Only the methods in the setup allowlist** (`isBootstrapMethod`) can be called.
 * - The password and one-time code are used for the login and then forgotten; they never appear in an error message.
 */
import type { TLSSocket } from 'node:tls';
import WebSocket from 'ws';
import { isBootstrapMethod, isPowerMethod, MethodNotAllowed } from './allowlist.ts';
import type { TlsSettings } from './config.ts';

export type BootstrapErrorKind = 'tls' | 'network' | 'auth' | 'otp' | 'protocol' | 'timeout' | 'call';

export class BootstrapError extends Error {
	override name = 'BootstrapError';
	readonly kind: BootstrapErrorKind;
	constructor(kind: BootstrapErrorKind, message: string) {
		super(message);
		this.kind = kind;
	}
}

export interface AdminLogin {
	username: string;
	password: string;
	/** The current one-time code, for an administrator with two-factor authentication. */
	otp?: string;
}

export interface BootstrapOptions {
	url: string;
	tls: TlsSettings;
	timeoutMs?: number;
	/** For tests against a plain ws:// fake. */
	allowInsecureTransport?: boolean;
	/** Which allowlist the session answers to: setting a server up (default) or the power controls. */
	purpose?: 'setup' | 'power';
}

interface Pending {
	resolve: (value: unknown) => void;
	reject: (err: Error) => void;
	timer: ReturnType<typeof setTimeout>;
}

export class BootstrapSession {
	readonly #ws: WebSocket;
	readonly #timeoutMs: number;
	readonly #pending = new Map<number, Pending>();
	#nextId = 1;
	#closed = false;
	/** Strings that must never show up in a message: the password and the code. */
	readonly #secrets: string[];

	readonly #purpose: 'setup' | 'power';

	private constructor(ws: WebSocket, timeoutMs: number, secrets: string[], purpose: 'setup' | 'power') {
		this.#purpose = purpose;
		this.#ws = ws;
		this.#timeoutMs = timeoutMs;
		this.#secrets = secrets;
		ws.on('message', (data) => this.#onMessage(data));
		ws.on('close', () => this.#failAll(new BootstrapError('network', 'The connection to the server closed.')));
	}

	/** Connects, checks the certificate, logs in. Throws a BootstrapError whose message is safe to show. */
	static async open(options: BootstrapOptions, login: AdminLogin): Promise<BootstrapSession> {
		const url = new URL(options.url);
		if (url.protocol !== 'wss:' && !(options.allowInsecureTransport && url.protocol === 'ws:')) {
			throw new BootstrapError('tls', 'Remora only sends an administrator login over TLS (wss://).');
		}
		if (options.tls.insecure) throw new BootstrapError('tls', 'An administrator login is never sent without checking the server\'s certificate.');
		const timeoutMs = options.timeoutMs ?? 20_000;
		const pinned = options.tls.fingerprint256;
		const secrets = [login.password, login.otp ?? ''].filter(Boolean);
		const ws = new WebSocket(options.url, { handshakeTimeout: 10_000, rejectUnauthorized: !pinned && url.protocol === 'wss:', maxPayload: 16 * 1024 * 1024 });
		let verified = !pinned || url.protocol !== 'wss:';
		const session = await new Promise<BootstrapSession>((resolve, reject) => {
			const fail = (err: BootstrapError) => {
				ws.terminate();
				reject(err);
			};
			ws.on('upgrade', (res) => {
				if (!pinned) return;
				const actual = (res.socket as TLSSocket).getPeerCertificate?.().fingerprint256;
				if (actual?.toUpperCase() === pinned) verified = true;
				else fail(new BootstrapError('tls', `The server's certificate (${actual ?? 'none'}) is not the one that was pinned. Nothing was sent.`));
			});
			ws.on('error', (err) => {
				if (/Unexpected server response: 404/.test(err.message)) return fail(new BootstrapError('protocol', 'This server does not offer the API version Remora is built for.'));
				if (/certificate|self[- ]signed|CERT_|SSL/i.test(err.message)) return fail(new BootstrapError('tls', 'The server\'s certificate is not trusted. Read and pin its fingerprint first.'));
				fail(new BootstrapError('network', `Could not connect: ${scrub(err.message, secrets)}`));
			});
			ws.on('open', () => {
				if (!verified) return fail(new BootstrapError('tls', 'The server\'s certificate could not be checked. Nothing was sent.'));
				resolve(new BootstrapSession(ws, timeoutMs, secrets, options.purpose ?? 'setup'));
			});
		});
		try {
			await session.#login(login);
		} catch (err) {
			await session.close();
			throw err;
		}
		return session;
	}

	async #login(login: AdminLogin): Promise<void> {
		let res = (await this.#send('auth.login_ex', [{ mechanism: 'PASSWORD_PLAIN', username: login.username, password: login.password, login_options: { user_info: false } }])) as { response_type?: string } | null;
		if (res?.response_type === 'OTP_REQUIRED') {
			if (!login.otp) throw new BootstrapError('otp', 'This administrator uses two-factor authentication: enter the current one-time code as well.');
			res = (await this.#send('auth.login_ex_continue', [{ mechanism: 'OTP_TOKEN', otp_token: login.otp }])) as { response_type?: string } | null;
			if (res?.response_type !== 'SUCCESS') throw new BootstrapError('otp', 'The one-time code was not accepted.');
			return;
		}
		if (res?.response_type === 'SUCCESS') return;
		if (res?.response_type === 'EXPIRED') throw new BootstrapError('auth', 'That administrator\'s password has expired: change it in TrueNAS first.');
		// AUTH_ERR, REDIRECT or anything else: the same words, so nothing is learnt about which accounts exist
		throw new BootstrapError('auth', 'The administrator name or password was not accepted.');
	}

	/** One call, checked against the setup allowlist. Throws BootstrapError with TrueNAS's own reason when the call fails. */
	call(method: string, params: unknown[] = []): Promise<unknown> {
		const allowed = this.#purpose === 'power' ? isPowerMethod(method) : isBootstrapMethod(method);
		if (!allowed) return Promise.reject(new MethodNotAllowed(method, this.#purpose));
		return this.#send(method, params);
	}

	#send(method: string, params: unknown[]): Promise<unknown> {
		if (this.#closed) return Promise.reject(new BootstrapError('network', 'The session is closed.'));
		return new Promise((resolve, reject) => {
			const id = this.#nextId++;
			const timer = setTimeout(() => {
				this.#pending.delete(id);
				reject(new BootstrapError('timeout', 'TrueNAS did not answer in time.'));
			}, this.#timeoutMs);
			this.#pending.set(id, { resolve, reject, timer });
			this.#ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }), (err) => {
				if (!err) return;
				clearTimeout(timer);
				this.#pending.delete(id);
				reject(new BootstrapError('network', 'Could not send to the server.'));
			});
		});
	}

	#onMessage(data: WebSocket.RawData): void {
		let msg: { id?: number; result?: unknown; error?: { message?: string; data?: { reason?: string } } };
		try {
			msg = JSON.parse(data.toString());
		} catch {
			return;
		}
		if (typeof msg.id !== 'number') return;
		const p = this.#pending.get(msg.id);
		if (!p) return;
		this.#pending.delete(msg.id);
		clearTimeout(p.timer);
		if (msg.error) {
			const reason = msg.error.data?.reason ?? msg.error.message ?? 'The call failed.';
			p.reject(new BootstrapError('call', scrub(reason, this.#secrets)));
		} else p.resolve(msg.result);
	}

	#failAll(err: Error): void {
		for (const [id, p] of this.#pending) {
			clearTimeout(p.timer);
			p.reject(err);
			this.#pending.delete(id);
		}
	}

	/** Logs out (best effort) and drops the connection. Safe to call twice. */
	async close(): Promise<void> {
		if (this.#closed) return;
		try {
			await Promise.race([this.#send('auth.logout', []), new Promise((r) => setTimeout(r, 2000))]);
		} catch {
			// closing anyway
		}
		this.#closed = true;
		this.#failAll(new BootstrapError('network', 'The session is closed.'));
		this.#ws.terminate();
	}
}

function scrub(message: string, secrets: readonly string[]): string {
	let m = message;
	for (const s of secrets) if (s.length >= 3) m = m.split(s).join('…');
	return m.length > 400 ? `${m.slice(0, 397)}…` : m;
}
