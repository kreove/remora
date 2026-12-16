/**
 * Logging in to a VM's VNC display on the server's side, with a password Remora keeps (see console-passwords.ts), so the person is not asked for it
 * at every console. The display speaks RFB: version, security types, and for VNC authentication a 16-byte challenge that is answered with the
 * password's DES encryption. Remora does that here, and then the browser's noVNC is told (by `ConsoleSessions`) that the display needs no password.
 * Only RFB 3.7 and later (QEMU, which TrueNAS uses, speaks 3.8). The password is used for the answer and never written anywhere.
 */
import { createCipheriv } from 'node:crypto';
import type net from 'node:net';

export class RfbAuthError extends Error {
	override name = 'RfbAuthError';
	/** `refused`: the display said no to the password. `unsupported`: not something Remora speaks. `failed`: the connection or the display broke off. */
	readonly kind: 'refused' | 'unsupported' | 'failed';
	constructor(message: string, kind: 'refused' | 'unsupported' | 'failed') {
		super(message);
		this.kind = kind;
	}
}

const reverseBits = (b: number): number => {
	let r = 0;
	for (let i = 0; i < 8; i++) r = (r << 1) | ((b >> i) & 1);
	return r;
};

/**
 * The answer to a VNC authentication challenge: DES-ECB of the 16 bytes under the password's first 8 characters (zero padded) with each key byte's bits
 * reversed, which is how VNC does it. OpenSSL 3 no longer offers plain DES, but two-key 3DES with both keys equal is exactly single DES.
 */
export function vncResponse(password: string, challenge: Uint8Array): Buffer {
	const pw = Buffer.from(password, 'latin1');
	const key = Buffer.alloc(8);
	for (let i = 0; i < 8; i++) key[i] = reverseBits(pw[i] ?? 0);
	const cipher = createCipheriv('des-ede', Buffer.concat([key, key]), null);
	cipher.setAutoPadding(false);
	return Buffer.concat([cipher.update(challenge), cipher.final()]);
}

/** Reads exact byte counts from a socket. */
function makeReader(socket: net.Socket) {
	let buf = Buffer.alloc(0);
	let waiting: { n: number; resolve: (b: Buffer) => void } | null = null;
	let error: Error | null = null;
	let fail: ((e: Error) => void) | null = null;
	const flush = () => {
		if (waiting && buf.length >= waiting.n) {
			const w = waiting;
			waiting = null;
			const out = buf.subarray(0, w.n);
			buf = buf.subarray(w.n);
			w.resolve(Buffer.from(out));
		}
	};
	const onData = (d: Buffer) => {
		buf = Buffer.concat([buf, d]);
		flush();
	};
	const onEnd = () => {
		error = new RfbAuthError('The display closed the connection while logging in.', 'failed');
		fail?.(error);
	};
	const onError = (e: Error) => {
		error = new RfbAuthError(`The display connection failed while logging in (${(e as NodeJS.ErrnoException).code ?? e.message}).`, 'failed');
		fail?.(error);
	};
	socket.on('data', onData);
	socket.once('end', onEnd);
	socket.once('close', onEnd);
	socket.once('error', onError);
	socket.resume();
	return {
		read(n: number): Promise<Buffer> {
			if (error) return Promise.reject(error);
			return new Promise((resolve, reject) => {
				waiting = { n, resolve };
				fail = reject;
				flush();
			});
		},
		/** Stops reading; whatever the display sent beyond what was asked for is put back on the socket. */
		release(): void {
			socket.off('data', onData);
			socket.off('end', onEnd);
			socket.off('close', onEnd);
			socket.off('error', onError);
			if (buf.length) socket.unshift(buf);
			buf = Buffer.alloc(0);
			socket.pause();
		}
	};
}

/**
 * Runs the RFB handshake up to and including the security result, on a connected, paused socket. Resolves when the display accepted the login (or needs
 * none); leaves the socket paused, ready for ClientInit. Throws RfbAuthError.
 */
export async function rfbLogin(socket: net.Socket, password: string, timeoutMs = 5000): Promise<void> {
	const r = makeReader(socket);
	let timer: NodeJS.Timeout | undefined;
	const limit = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new RfbAuthError('The display did not answer the login in time.', 'failed')), timeoutMs);
	});
	const reason = async (): Promise<string> => {
		const len = (await r.read(4)).readUInt32BE(0);
		return len > 0 && len < 1024 ? (await r.read(len)).toString('utf8').replace(/[\0-\x1f\x7f]/g, ' ').trim() : '';
	};
	const run = async (): Promise<void> => {
		const version = (await r.read(12)).toString('latin1');
		const m = /^RFB (\d{3})\.(\d{3})\n$/.exec(version);
		if (!m) throw new RfbAuthError('That is not a VNC display.', 'unsupported');
		if (Number(m[1]) !== 3 || Number(m[2]) < 7) throw new RfbAuthError(`The display speaks RFB ${m[1]}.${m[2]}, and Remora only logs in to 3.7 and later.`, 'unsupported');
		socket.write('RFB 003.008\n');
		const count = (await r.read(1))[0]!;
		if (count === 0) throw new RfbAuthError(`The display refused the connection: ${(await reason()) || 'no reason given'}.`, 'failed');
		const types = [...(await r.read(count))];
		if (types.includes(2)) {
			socket.write(Buffer.from([2]));
			const challenge = await r.read(16);
			socket.write(vncResponse(password, challenge));
		} else if (types.includes(1)) {
			socket.write(Buffer.from([1]));
		} else {
			throw new RfbAuthError(`The display wants a kind of login Remora does not speak (${types.join(', ')}).`, 'unsupported');
		}
		const result = (await r.read(4)).readUInt32BE(0);
		if (result !== 0) {
			const why = await reason().catch(() => '');
			throw new RfbAuthError(`The display refused the saved password${why ? `: ${why}` : '.'}`, 'refused');
		}
	};
	try {
		await Promise.race([run(), limit]);
	} finally {
		clearTimeout(timer);
		r.release();
	}
}
