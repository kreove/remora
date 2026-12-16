import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RfbAuthError, rfbLogin, vncResponse } from './rfb-auth.ts';
import { ConsoleError, ConsoleSessions } from './vm-console.ts';

const kim = { id: 'u1', name: 'Kim' };

describe('vncResponse', () => {
	it('is DES under the password with each key byte bit-reversed (FIPS vector: key 133457799BBCDFF1, text 0123456789ABCDEF -> 85E813540F0AB405)', () => {
		// The VNC key is the FIPS key with every byte bit-reversed, so give the password the reversed bytes.
		const rev = (b: number) => parseInt(b.toString(2).padStart(8, '0').split('').reverse().join(''), 2);
		const fipsKey = Buffer.from('133457799BBCDFF1', 'hex');
		const password = Buffer.from([...fipsKey].map(rev)).toString('latin1');
		const out = vncResponse(password, Buffer.from('0123456789ABCDEF0123456789ABCDEF', 'hex'));
		expect(out.toString('hex').toUpperCase()).toBe('85E813540F0AB40585E813540F0AB405');
	});
	it('only the first eight characters count, a short password is zero padded', () => {
		const c = Buffer.alloc(16, 7);
		expect(vncResponse('12345678extra', c).equals(vncResponse('12345678', c))).toBe(true);
		expect(vncResponse('abc', c).equals(vncResponse('abc\0\0\0\0\0', c))).toBe(true);
		expect(vncResponse('abc', c).equals(vncResponse('abd', c))).toBe(false);
	});
});

/** A VNC display that accepts one password (or none), as QEMU does: RFB 3.8, security types, challenge, result. */
function fakeDisplay(opts: { password: string | null; version?: string; types?: number[] }) {
	const received: Buffer[] = [];
	const server = net.createServer((s) => {
		s.on('error', () => {});
		let stage = 'version';
		let buf = Buffer.alloc(0);
		const challenge = Buffer.from('0123456789abcdef');
		s.write(opts.version ?? 'RFB 003.008\n');
		s.on('data', (d: Buffer) => {
			buf = Buffer.concat([buf, d]);
			if (stage === 'version' && buf.length >= 12) {
				buf = buf.subarray(12);
				stage = 'type';
				const types = opts.types ?? (opts.password === null ? [1] : [2]);
				s.write(Buffer.from([types.length, ...types]));
			}
			if (stage === 'type' && buf.length >= 1) {
				const t = buf[0]!;
				buf = buf.subarray(1);
				if (t === 2) {
					stage = 'response';
					s.write(challenge);
				} else {
					stage = 'open';
					s.write(Buffer.alloc(4));
				}
			}
			if (stage === 'response' && buf.length >= 16) {
				const ok = buf.subarray(0, 16).equals(vncResponse(opts.password ?? '', challenge));
				buf = buf.subarray(16);
				stage = 'open';
				if (ok) s.write(Buffer.alloc(4));
				else {
					const why = Buffer.from('Authentication failed');
					const head = Buffer.alloc(8);
					head.writeUInt32BE(1, 0);
					head.writeUInt32BE(why.length, 4);
					s.write(Buffer.concat([head, why]));
					s.end();
				}
			}
			if (stage === 'open' && buf.length) {
				received.push(Buffer.from(buf));
				buf = Buffer.alloc(0);
			}
		});
	});
	return { server, received };
}

describe('rfbLogin and the console with a saved password', () => {
	let display: ReturnType<typeof fakeDisplay>;
	let port: number;
	const start = async (opts: Parameters<typeof fakeDisplay>[0]) => {
		display = fakeDisplay(opts);
		await new Promise<void>((r) => display.server.listen(0, '127.0.0.1', r));
		port = (display.server.address() as net.AddressInfo).port;
	};
	afterEach(async () => {
		await new Promise<void>((r) => display.server.close(() => r()));
	});
	beforeEach(() => {});

	const connect = () => new Promise<net.Socket>((resolve) => { const s = net.connect({ host: '127.0.0.1', port }, () => { s.pause(); resolve(s); }); s.on('error', () => {}); });

	it('logs in with the right password', async () => {
		await start({ password: 'secret12' });
		const s = await connect();
		await expect(rfbLogin(s, 'secret12', 1000)).resolves.toBeUndefined();
		s.destroy();
	});
	it('says the password was refused, with TrueNAS’s reason', async () => {
		await start({ password: 'secret12' });
		const s = await connect();
		const err = await rfbLogin(s, 'wrongpw', 1000).catch((e) => e);
		expect(err).toBeInstanceOf(RfbAuthError);
		expect(err.kind).toBe('refused');
		expect(err.message).toMatch(/refused the saved password: Authentication failed/);
		s.destroy();
	});
	it('a display without a password is passed through', async () => {
		await start({ password: null });
		const s = await connect();
		await expect(rfbLogin(s, 'anything', 1000)).resolves.toBeUndefined();
		s.destroy();
	});
	it('refuses a display that is not VNC, an old one, or one with another login', async () => {
		await start({ password: 'x', version: 'SSH-2.0-hello\n' });
		let s = await connect();
		await expect(rfbLogin(s, 'x', 1000)).rejects.toMatchObject({ kind: 'unsupported' });
		s.destroy();
		await new Promise<void>((r) => display.server.close(() => r()));
		await start({ password: 'x', version: 'RFB 003.003\n' });
		s = await connect();
		await expect(rfbLogin(s, 'x', 1000)).rejects.toMatchObject({ kind: 'unsupported' });
		s.destroy();
		await new Promise<void>((r) => display.server.close(() => r()));
		await start({ password: 'x', types: [16] });
		s = await connect();
		await expect(rfbLogin(s, 'x', 1000)).rejects.toMatchObject({ kind: 'unsupported' });
		s.destroy();
	});
	it('gives up when the display says nothing', async () => {
		display = { server: net.createServer(() => {}), received: [] };
		await new Promise<void>((r) => display.server.listen(0, '127.0.0.1', r));
		port = (display.server.address() as net.AddressInfo).port;
		const s = await connect();
		await expect(rfbLogin(s, 'x', 150)).rejects.toMatchObject({ kind: 'failed' });
		s.destroy();
	});

	describe('ConsoleSessions with a password', () => {
		const sessions = () => new ConsoleSessions(() => {}, { connectMs: 1000, detachedMs: 2000, lifetimeMs: 60_000 });
		const readN = async (reader: ReadableStreamDefaultReader<Uint8Array>, n: number): Promise<Buffer> => {
			let out = Buffer.alloc(0);
			while (out.length < n) {
				const { value, done } = await reader.read();
				if (done) break;
				out = Buffer.concat([out, Buffer.from(value)]);
			}
			return out;
		};

		it('tells the browser the display needs no password, swallows its half of the greeting and passes the rest on', async () => {
			await start({ password: 'secret12' });
			const ss = sessions();
			const info = await ss.open({ server: 'primary', actor: kim, vmId: 1, vmName: 'v', host: '127.0.0.1', port, password: 'secret12' });
			expect(info.savedPassword).toBe(true);
			const reader = ss.attach(info.id, kim).getReader();
			expect((await readN(reader, 12)).toString()).toBe('RFB 003.008\n');
			// noVNC answers with its version, in two pieces, and the security type it picked
			await ss.write(info.id, kim, Buffer.from('RFB 003'));
			await ss.write(info.id, kim, Buffer.from('.008\n'));
			expect([...(await readN(reader, 2))]).toEqual([1, 1]);
			await ss.write(info.id, kim, Buffer.from([1]));
			expect([...(await readN(reader, 4))]).toEqual([0, 0, 0, 0]);
			// ClientInit goes through to the display
			await ss.write(info.id, kim, Buffer.from([1]));
			await new Promise((r) => setTimeout(r, 50));
			expect(Buffer.concat(display.received)).toEqual(Buffer.from([1]));
			ss.closeAll('done');
		});
		it('a wrong saved password is a ConsoleError that says so and nothing stays open', async () => {
			await start({ password: 'secret12' });
			const ss = sessions();
			const err = await ss.open({ server: 'primary', actor: kim, vmId: 1, vmName: 'v', host: '127.0.0.1', port, password: 'nope' }).catch((e) => e);
			expect(err).toBeInstanceOf(ConsoleError);
			expect(err.code).toBe('password-refused');
			expect(err.status).toBe(409);
			expect(ss.size).toBe(0);
		});
		it('without a password the bytes are untouched, as before', async () => {
			await start({ password: 'secret12' });
			const ss = sessions();
			const info = await ss.open({ server: 'primary', actor: kim, vmId: 1, vmName: 'v', host: '127.0.0.1', port });
			expect(info.savedPassword).toBe(false);
			const reader = ss.attach(info.id, kim).getReader();
			expect((await readN(reader, 12)).toString()).toBe('RFB 003.008\n');
			ss.closeAll('done');
		});
	});
});
