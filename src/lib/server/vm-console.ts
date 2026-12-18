/**
 * Console sessions: a TCP connection from Remora to a running VM's VNC port, held on the server and tunnelled to the browser over plain HTTP
 * (a streaming GET carries the bytes down, POSTs carry them up), because the deployment has no WebSocket upgrade path. The bytes are the RFB
 * stream, untouched: Remora does not read, store or log them. A VNC password, if the display has one, is either typed into the browser's noVNC and
 * used there to answer TrueNAS's challenge (it never reaches this file), or, when the person saved one (console-passwords.ts), used here to log in on the
 * server's side (rfb-auth.ts): the browser's noVNC is then told by this file that the display needs no password, so it never holds the saved one.
 *
 * Safety: the target (host and port) comes only from the caller after it has read the display from TrueNAS (`consoleTarget`), never from the
 * browser; a session belongs to the person who opened it; there are few of them (`MAX_SESSIONS`, `MAX_PER_USER`); one with no browser attached
 * is closed after `DETACHED_MS`, and none lives longer than `MAX_LIFETIME_MS`. Opening and closing are audited by the caller's `record`.
 */
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import { RfbAuthError, rfbLogin } from './rfb-auth.ts';
import type { Actor } from './writer.ts';

export const MAX_SESSIONS = 4;
export const MAX_PER_USER = 2;
export const CONNECT_MS = 5_000;
export const DETACHED_MS = 30_000;
export const MAX_LIFETIME_MS = 4 * 60 * 60_000;
/** The most bytes one upstream POST may carry. */
export const MAX_UP_BYTES = 256 * 1024;

export class ConsoleError extends Error {
	override name = 'ConsoleError';
	readonly status: 404 | 409 | 502 | 413;
	/** `password-refused`: the saved password was not accepted by the display. */
	readonly code: 'password-refused' | null;
	constructor(message: string, status: 404 | 409 | 502 | 413 = 409, code: 'password-refused' | null = null) {
		super(message);
		this.status = status;
		this.code = code;
	}
}

export interface ConsoleInfo {
	id: string;
	server: string;
	vmId: number;
	vmName: string;
	host: string;
	port: number;
	actor: Actor;
	openedAt: number;
	/** The display was logged in to with a password Remora keeps. */
	savedPassword: boolean;
	/** A short session that only takes one picture of the screen for the Virtual machines page (no keyboard or pointer). */
	preview: boolean;
}

/** A preview session is only meant to take one picture, so it never lives long even if the browser forgets to close it. */
export const PREVIEW_LIFETIME_MS = 60_000;

interface Session extends ConsoleInfo {
	socket: net.Socket;
	attached: boolean;
	detachTimer: NodeJS.Timeout | null;
	lifeTimer: NodeJS.Timeout;
	closed: boolean;
	/** After a server-side login the browser is told the display needs no password: this is where that little exchange is. */
	pre: { skip: number; stage: 0 | 1 } | null;
	push: ((bytes: Uint8Array) => void) | null;
	/** Bytes down and up, for the closing audit entry. */
	down: number;
	up: number;
}

export type ConsoleRecord = (event: 'open' | 'close', info: ConsoleInfo, detail: { reason?: string; down?: number; up?: number }) => void;

export class ConsoleSessions {
	readonly #sessions = new Map<string, Session>();
	readonly #record: ConsoleRecord;
	readonly #timing: { connectMs: number; detachedMs: number; lifetimeMs: number };

	constructor(record: ConsoleRecord, timing: Partial<{ connectMs: number; detachedMs: number; lifetimeMs: number }> = {}) {
		this.#record = record;
		this.#timing = { connectMs: CONNECT_MS, detachedMs: DETACHED_MS, lifetimeMs: MAX_LIFETIME_MS, ...timing };
	}

	get size(): number {
		return this.#sessions.size;
	}

	/** Connects to the VNC port and holds the connection (paused: nothing is read until the browser attaches). Throws a ConsoleError. */
	async open(opts: { server: string; actor: Actor; vmId: number; vmName: string; host: string; port: number; password?: string | null; preview?: boolean }): Promise<ConsoleInfo> {
		if (this.#sessions.size >= MAX_SESSIONS) throw new ConsoleError(`${MAX_SESSIONS} consoles are open already. Close one first.`);
		const mine = [...this.#sessions.values()].filter((s) => s.actor.id === opts.actor.id).length;
		if (mine >= MAX_PER_USER) throw new ConsoleError(`You have ${MAX_PER_USER} consoles open already. Close one first.`);
		const socket = await new Promise<net.Socket>((resolve, reject) => {
			const s = net.connect({ host: opts.host, port: opts.port });
			const timer = setTimeout(() => {
				s.destroy();
				reject(new ConsoleError(`Could not reach the display at ${opts.host}:${opts.port} (no answer in ${Math.round(this.#timing.connectMs / 1000)} s). Is the VM running and the display bound to an address this server can reach?`, 502));
			}, this.#timing.connectMs);
			s.once('connect', () => {
				clearTimeout(timer);
				s.pause();
				resolve(s);
			});
			s.once('error', (err) => {
				clearTimeout(timer);
				reject(new ConsoleError(`Could not connect to the display at ${opts.host}:${opts.port}: ${(err as NodeJS.ErrnoException).code ?? err.message}.`, 502));
			});
		});
		const saved = typeof opts.password === 'string' && opts.password !== '';
		if (saved) {
			try {
				await rfbLogin(socket, opts.password!, this.#timing.connectMs);
			} catch (err) {
				socket.destroy();
				if (err instanceof RfbAuthError) throw new ConsoleError(err.message, err.kind === 'failed' ? 502 : 409, err.kind === 'refused' ? 'password-refused' : null);
				throw err;
			}
		}
		const id = randomBytes(24).toString('base64url');
		const info: ConsoleInfo = { id, server: opts.server, vmId: opts.vmId, vmName: opts.vmName, host: opts.host, port: opts.port, actor: opts.actor, openedAt: Date.now(), savedPassword: saved, preview: opts.preview === true };
		const session: Session = {
			...info,
			socket,
			attached: false,
			detachTimer: null,
			lifeTimer: setTimeout(() => this.close(id, 'time limit'), info.preview ? Math.min(PREVIEW_LIFETIME_MS, this.#timing.lifetimeMs) : this.#timing.lifetimeMs),
			closed: false,
			pre: saved ? { skip: 12, stage: 0 } : null,
			push: null,
			down: 0,
			up: 0
		};
		session.lifeTimer.unref?.();
		this.#sessions.set(id, session);
		socket.on('error', () => this.close(id, 'the display connection failed'));
		socket.on('close', () => this.close(id, 'the display closed the connection'));
		// With nobody attached the session is not kept for long.
		this.#armDetach(session);
		try {
			this.#record('open', info, {});
		} catch (err) {
			// The opening entry could not be written (the audit log is down): no console without a record.
			session.closed = true;
			this.#sessions.delete(id);
			if (session.detachTimer) clearTimeout(session.detachTimer);
			clearTimeout(session.lifeTimer);
			socket.destroy();
			throw err;
		}
		return info;
	}

	#get(id: string, actor: Actor): Session {
		const s = this.#sessions.get(id);
		if (!s || s.actor.id !== actor.id) throw new ConsoleError('That console is not open any more.', 404);
		return s;
	}

	#armDetach(s: Session): void {
		if (s.detachTimer) clearTimeout(s.detachTimer);
		s.detachTimer = setTimeout(() => this.close(s.id, 'the browser did not attach'), this.#timing.detachedMs);
		s.detachTimer.unref?.();
	}

	/** What the session is, or a 404 for anyone but its owner. */
	info(id: string, actor: Actor): ConsoleInfo {
		const { socket: _socket, attached: _a, detachTimer: _d, lifeTimer: _l, closed: _c, pre: _p, push: _ps, down: _dn, up: _u, ...info } = this.#get(id, actor);
		return info;
	}

	/** The bytes the display sends, as a stream. One stream at a time; when the browser stops reading, the session ends. */
	attach(id: string, actor: Actor): ReadableStream<Uint8Array> {
		const s = this.#get(id, actor);
		if (s.attached) throw new ConsoleError('This console is being watched already.');
		s.attached = true;
		if (s.detachTimer) clearTimeout(s.detachTimer);
		s.detachTimer = null;
		const socket = s.socket;
		return new ReadableStream<Uint8Array>({
			start: (controller) => {
				s.push = (bytes) => {
					try {
						controller.enqueue(bytes);
					} catch {
						/* closed */
					}
				};
				// A display Remora has already logged in to: greet the browser's noVNC as a display that needs no password.
				if (s.pre) controller.enqueue(new Uint8Array(Buffer.from('RFB 003.008\n', 'latin1')));
				socket.on('data', (chunk: Buffer) => {
					s.down += chunk.length;
					// copy: a Buffer from the pool may be reused
					controller.enqueue(new Uint8Array(chunk));
					if ((controller.desiredSize ?? 1) <= 0) socket.pause();
				});
				socket.on('end', () => {
					try {
						controller.close();
					} catch {
						/* already closed */
					}
				});
				socket.resume();
			},
			pull: () => {
				if (!s.closed) socket.resume();
			},
			cancel: () => {
				this.close(id, 'the browser disconnected');
			}
		});
	}

	/** Sends the browser's bytes to the display; resolves when they are handed to the network. */
	async write(id: string, actor: Actor, bytes: Uint8Array): Promise<void> {
		const s = this.#get(id, actor);
		if (bytes.length > MAX_UP_BYTES) throw new ConsoleError('That is too much to send at once.', 413);
		if (s.closed || s.socket.destroyed) throw new ConsoleError('That console is not open any more.', 404);
		// The browser's side of the greeting (its version, then the security type it picks) is answered here and not passed on: the display is past that already.
		let from = 0;
		while (s.pre && from < bytes.length) {
			const take = Math.min(s.pre.skip, bytes.length - from);
			s.pre.skip -= take;
			from += take;
			if (s.pre.skip > 0) break;
			if (s.pre.stage === 0) {
				s.push?.(new Uint8Array([1, 1])); // one security type: none
				s.pre = { skip: 1, stage: 1 };
			} else {
				s.push?.(new Uint8Array([0, 0, 0, 0])); // security result: ok
				s.pre = null;
			}
		}
		bytes = bytes.subarray(from);
		if (!bytes.length) return;
		s.up += bytes.length;
		await new Promise<void>((resolve, reject) => s.socket.write(bytes, (err) => (err ? reject(new ConsoleError('The display connection failed.', 502)) : resolve())));
	}

	/** Ends a session (idempotent). Audits it once. */
	close(id: string, reason: string): void {
		const s = this.#sessions.get(id);
		if (!s || s.closed) return;
		s.closed = true;
		this.#sessions.delete(id);
		if (s.detachTimer) clearTimeout(s.detachTimer);
		clearTimeout(s.lifeTimer);
		s.socket.destroy();
		const { socket: _s, attached: _a, detachTimer: _d, lifeTimer: _l, closed: _c, pre: _p, push: _ps, down, up, ...info } = s;
		try {
			this.#record('close', info, { reason, down, up });
		} catch {
			/* the closing entry is best effort: the opening one was written first */
		}
	}

	/** The owner closes it. */
	closeBy(id: string, actor: Actor): void {
		this.#get(id, actor);
		this.close(id, 'closed by the person');
	}

	closeAll(reason: string): void {
		for (const id of [...this.#sessions.keys()]) this.close(id, reason);
	}
}
