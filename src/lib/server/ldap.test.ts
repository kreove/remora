import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { bindRequest, enumerated, integer, LdapError, listOrganizationalUnits, octets, parseResponse, readTlv, searchOuRequest, tlv, type LdapChannel } from './ldap.ts';

const PASSWORD = 'S3cret-Pa55word!';
const FP = 'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';

const message = (id: number, op: Buffer) => tlv(0x30, integer(id), op);
const result = (tag: number, code: number, text = '') => tlv(tag, enumerated(code), octets(''), octets(text));
const bindOk = () => message(1, result(0x61, 0));
const entry = (dn: string) => message(2, tlv(0x64, octets(dn), tlv(0x30)));
const done = (code = 0) => message(2, result(0x65, code));

/** A pretend domain controller: records every operation tag it was sent and answers with what the test says. */
async function fakeDc(answer: (op: number, id: number, write: (b: Buffer) => void) => void) {
	const ops: number[] = [];
	const received: Buffer[] = [];
	const server = net.createServer((sock) => {
		let buf = Buffer.alloc(0);
		sock.on('error', () => {});
		sock.on('data', (c: Buffer) => {
			received.push(c);
			buf = Buffer.concat([buf, c]);
			for (;;) {
				const outer = readTlv(buf, 0);
				if (!outer) break;
				const id = readTlv(outer.value, 0)!;
				const op = readTlv(outer.value, id.end)!;
				ops.push(op.tag);
				buf = buf.subarray(outer.end);
				answer(op.tag, 0, (b) => sock.write(b));
			}
		});
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	const port = (server.address() as net.AddressInfo).port;
	const connect = (fingerprint = FP) => async (): Promise<LdapChannel> => ({ socket: net.connect(port, '127.0.0.1'), fingerprint256: fingerprint });
	return { ops, received, connect, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const opts = (connect: () => Promise<LdapChannel>, over: object = {}) => ({ host: 'dc1.ad.doman.dk', port: 636, fingerprint256: FP, baseDn: 'DC=ad,DC=doman,DC=dk', bindName: 'Administrator@ad.doman.dk', password: PASSWORD, timeoutMs: 2000, connect, ...over });

let dc: Awaited<ReturnType<typeof fakeDc>> | null = null;
afterEach(async () => {
	await dc?.close();
	dc = null;
});

describe('LDAP encoding', () => {
	it('writes a simple bind the way LDAP v3 wants it', () => {
		const b = bindRequest(1, 'a@b', 'pw');
		expect(b.toString('hex')).toBe('3011020101600c020103040361406280027077');
	});

	it('writes a single subtree search for organizationalUnit that asks for no attributes', () => {
		const frame = searchOuRequest(2, 'DC=a,DC=b', 2000, 20);
		const outer = readTlv(frame, 0)!;
		const idTlv = readTlv(outer.value, 0)!;
		const op = readTlv(outer.value, idTlv.end)!;
		expect(op.tag).toBe(0x63);
		const text = op.value.toString('latin1');
		expect(text).toContain('DC=a,DC=b');
		expect(text).toContain('organizationalUnit');
		expect(op.value.includes(Buffer.from('1.1'))).toBe(true);
	});

	it('reads long lengths and signals an incomplete frame with null', () => {
		const big = octets('x'.repeat(300));
		expect(readTlv(big, 0)!.value.length).toBe(300);
		expect(readTlv(big.subarray(0, 100), 0)).toBeNull();
		expect(() => readTlv(Buffer.from([0x30, 0x85, 1, 2, 3, 4, 5]), 0)).toThrow(LdapError);
	});

	it('reads results and entries', () => {
		expect(parseResponse(bindOk())).toMatchObject({ kind: 'bind', code: 0 });
		expect(parseResponse(message(1, result(0x61, 49, 'bad')))).toMatchObject({ kind: 'bind', code: 49, message: 'bad' });
		expect(parseResponse(entry('OU=A,DC=x'))).toMatchObject({ kind: 'entry', dn: 'OU=A,DC=x' });
		expect(parseResponse(done(4))).toMatchObject({ kind: 'done', code: 4 });
		expect(() => parseResponse(Buffer.from([0x04, 0x00]))).toThrow(LdapError);
	});
});

describe('listOrganizationalUnits', () => {
	const happy = (op: number, _id: number, write: (b: Buffer) => void) => {
		if (op === 0x60) write(bindOk());
		if (op === 0x63) {
			write(entry('OU=Servers,DC=ad,DC=doman,DC=dk'));
			write(entry('OU=Storage,OU=Servers,DC=ad,DC=doman,DC=dk'));
			write(done());
		}
	};

	it('binds, searches once, unbinds and returns the names', async () => {
		dc = await fakeDc(happy);
		const r = await listOrganizationalUnits(opts(dc.connect()));
		expect(r).toEqual({ dns: ['OU=Servers,DC=ad,DC=doman,DC=dk', 'OU=Storage,OU=Servers,DC=ad,DC=doman,DC=dk'], truncated: false });
		await new Promise((r) => setTimeout(r, 50));
		expect(dc.ops).toEqual([0x60, 0x63, 0x42]); // bind, search, unbind: nothing else is ever sent
	});

	it('copes with answers that arrive in single bytes', async () => {
		dc = await fakeDc((op, _id, write) => {
			const all = op === 0x60 ? bindOk() : op === 0x63 ? Buffer.concat([entry('OU=A,DC=ad,DC=doman,DC=dk'), done()]) : null;
			if (!all) return;
			let i = 0;
			const t = setInterval(() => {
				write(all.subarray(i, i + 1));
				if (++i >= all.length) clearInterval(t);
			}, 0);
		});
		const r = await listOrganizationalUnits(opts(dc.connect()));
		expect(r.dns).toEqual(['OU=A,DC=ad,DC=doman,DC=dk']);
	});

	it('says plainly when the login is refused, without the password in the message', async () => {
		dc = await fakeDc((op, _i, write) => {
			if (op === 0x60) write(message(1, result(0x61, 49, `80090308: LdapErr: DSID-0C09044E, data 52e, ${PASSWORD}`)));
		});
		const err = await listOrganizationalUnits(opts(dc.connect())).catch((e) => e);
		expect(err).toBeInstanceOf(LdapError);
		expect(err.message).toMatch(/did not accept the administrator name or password/);
		expect(err.message).not.toContain(PASSWORD);
	});

	it('sends nothing at all when the certificate is not the confirmed one', async () => {
		dc = await fakeDc(happy);
		const err = await listOrganizationalUnits(opts(dc.connect('11:22:33'))).catch((e) => e);
		expect(err.message).toMatch(/different certificate/);
		await new Promise((r) => setTimeout(r, 50));
		expect(dc.received).toHaveLength(0);
		const none = await listOrganizationalUnits(opts(dc.connect(), { fingerprint256: '' })).catch((e) => e);
		expect(none.message).toMatch(/different certificate/);
		expect(dc.received).toHaveLength(0);
	});

	it('tells the person when the controller stopped at its size limit', async () => {
		dc = await fakeDc((op, _i, write) => {
			if (op === 0x60) write(bindOk());
			if (op === 0x63) write(Buffer.concat([entry('OU=A,DC=ad,DC=doman,DC=dk'), done(4)]));
		});
		expect(await listOrganizationalUnits(opts(dc.connect()))).toMatchObject({ truncated: true, dns: ['OU=A,DC=ad,DC=doman,DC=dk'] });
	});

	it('refuses something that is not LDAP and gives up when nothing answers', async () => {
		dc = await fakeDc((op, _i, write) => {
			if (op === 0x60) write(Buffer.from('HTTP/1.1 400 Bad Request\r\n\r\n'));
		});
		await expect(listOrganizationalUnits(opts(dc.connect()))).rejects.toThrow(/not LDAP/);
		await dc.close();
		dc = await fakeDc(() => {});
		await expect(listOrganizationalUnits(opts(dc.connect(), { timeoutMs: 150 }))).rejects.toThrow(/did not answer in time/);
	});

	it('reports a connection that cannot be made', async () => {
		const err = await listOrganizationalUnits(opts(async () => Promise.reject(new Error('ECONNREFUSED')))).catch((e) => e);
		expect(err.message).toMatch(/Could not connect to dc1.ad.doman.dk on port 636/);
	});
});
