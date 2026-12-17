import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bindName, domainToBaseDn, ouPathProblem, ouPaths, parseDn } from '../directory.ts';
import { setAuditSink } from './audit.ts';
import { listDomainOus, parseOuInput, readControllerCertificate } from './directory-ous.ts';
import { enumerated, integer, octets, readTlv, tlv, type LdapChannel } from './ldap.ts';
import { InputError } from './shares.ts';

const PASSWORD = 'S3cret-Pa55word!';
const FP = 'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';
const cred = { username: 'Administrator', password: PASSWORD };
const base = 'DC=ad,DC=doman,DC=dk';

describe('OU names and paths', () => {
	it('builds the base and parses a DN with escapes', () => {
		expect(domainToBaseDn('ad.doman.dk')).toBe(base);
		expect(parseDn('OU=A\\, B,OU=Servers,DC=ad,DC=doman,DC=dk')).toEqual([['OU', 'A, B'], ['OU', 'Servers'], ['DC', 'ad'], ['DC', 'doman'], ['DC', 'dk']]);
		expect(parseDn('nonsense')).toBeNull();
	});

	it('accepts an empty path (the default) and OU names without special characters', () => {
		expect(ouPathProblem('')).toBeNull();
		expect(ouPathProblem('Servers/Storage Nodes')).toBeNull();
		expect(ouPathProblem('Servers//x')).toMatch(/OU name/);
		expect(ouPathProblem('Servers/ x')).toMatch(/OU name/);
		expect(ouPathProblem('a,b')).toMatch(/OU name/);
		expect(ouPathProblem('a\\b')).toMatch(/OU name/);
		expect(ouPathProblem('x'.repeat(65))).toMatch(/OU name/);
	});

	it('turns the OUs found into sorted paths and leaves out what a path cannot reach', () => {
		const found = [
			`OU=Storage,OU=Servers,${base}`,
			`OU=Servers,${base}`,
			`OU=Alpha,${base}`,
			`OU=InContainer,CN=Users,${base}`,
			`OU=Elsewhere,DC=other,DC=dk`,
			`OU=Odd\\, name,${base}`,
			`OU=servers,${base}`,
			`OU=Servers,${base}`
		];
		expect(ouPaths(found, 'ad.doman.dk')).toEqual([
			{ path: 'Alpha', name: 'Alpha', depth: 0 },
			{ path: 'Servers', name: 'Servers', depth: 0 },
			{ path: 'Servers/Storage', name: 'Storage', depth: 1 }
		]);
	});

	it('binds as user@domain unless the person wrote a UPN or DOMAIN\\user', () => {
		expect(bindName('Administrator', 'ad.doman.dk')).toBe('Administrator@ad.doman.dk');
		expect(bindName('admin@ad.doman.dk', 'ad.doman.dk')).toBe('admin@ad.doman.dk');
		expect(bindName('AD\\admin', 'ad.doman.dk')).toBe('AD\\admin');
	});
});

describe('parseOuInput', () => {
	it('takes a certificate request with only the domain', () => {
		expect(parseOuInput({ action: 'certificate', domain: ' AD.Doman.DK ' })).toEqual({ action: 'certificate', domain: 'ad.doman.dk' });
		expect(() => parseOuInput({ action: 'certificate', domain: 'ad.doman.dk', host: 'x' })).toThrow(/Not accepted here: host/);
		expect(() => parseOuInput({ action: 'certificate', domain: '10.1.1.1' })).toThrow(InputError);
	});

	it('takes a list request with host, fingerprint and login, and refuses every other key', () => {
		const ok = { action: 'list', domain: 'ad.doman.dk', host: 'dc1.ad.doman.dk', fingerprint256: FP, credential: cred };
		expect(parseOuInput(ok)).toMatchObject({ action: 'list', host: 'dc1.ad.doman.dk', login: cred });
		for (const extra of ['port', 'base', 'filter', 'bind']) expect(() => parseOuInput({ ...ok, [extra]: 'x' }), extra).toThrow(/Not accepted here/);
		expect(() => parseOuInput({ ...ok, credential: { ...cred, domain: 'x' } })).toThrow(/Not accepted here: domain/);
		expect(() => parseOuInput({ ...ok, host: 'dc1/..' })).toThrow(/domain controller first/);
		expect(() => parseOuInput({ ...ok, fingerprint256: 'abc' })).toThrow(/Confirm/);
		expect(() => parseOuInput({ ...ok, credential: { username: '', password: PASSWORD } })).toThrow(InputError);
	});

	it('never puts the password in an error', () => {
		try {
			parseOuInput({ action: 'list', domain: 'ad.doman.dk', host: 'dc1', fingerprint256: 'x', credential: { username: 'a', password: PASSWORD } });
		} catch (e) {
			expect((e as Error).message).not.toContain(PASSWORD);
		}
	});
});

describe('the lookup', () => {
	const actor = { id: 'oid-1', name: 'Kim' };
	let audit: string[];
	beforeEach(() => {
		audit = [];
		setAuditSink((l) => audit.push(l));
	});
	afterEach(() => setAuditSink((l) => console.log(l)));

	it('reads the certificate of the first controller that answers', async () => {
		const seen: string[] = [];
		const read = async (host: string) => {
			seen.push(host);
			if (host === 'dc1.ad.doman.dk') throw new Error('refused');
			return { fingerprint256: FP, subject: 'CN=dc2', issuer: 'CN=ca', validFrom: 'a', validTo: 'b' };
		};
		const c = await readControllerCertificate('ad.doman.dk', async () => ['dc1.ad.doman.dk', 'dc2.ad.doman.dk'], read);
		expect(c).toMatchObject({ host: 'dc2.ad.doman.dk', port: 636, fingerprint256: FP });
		expect(seen).toEqual(['dc1.ad.doman.dk', 'dc2.ad.doman.dk']);
		await expect(readControllerCertificate('ad.doman.dk', async () => ['dc1'], async () => Promise.reject(new Error('refused')))).rejects.toThrow(/No domain controller of ad.doman.dk answered on LDAPS/);
	});

	it('refuses a host the domain does not list, and sends no login to it', async () => {
		let connected = false;
		const connect = async (): Promise<LdapChannel> => {
			connected = true;
			throw new Error('should not connect');
		};
		const input = parseOuInput({ action: 'list', domain: 'ad.doman.dk', host: 'evil.example.com', fingerprint256: FP, credential: cred });
		await expect(listDomainOus(actor, input as never, async () => ['dc1.ad.doman.dk'], connect)).rejects.toThrow(/not one of the domain controllers/);
		expect(connected).toBe(false);
		expect(audit).toHaveLength(0);
	});

	it('lists the OUs as paths, audits the lookup and keeps the password out of the log', async () => {
		const message = (id: number, op: Buffer) => tlv(0x30, integer(id), op);
		const result = (tag: number, code: number) => tlv(tag, enumerated(code), octets(''), octets(''));
		const server = net.createServer((sock) => {
			let buf = Buffer.alloc(0);
			sock.on('error', () => {});
			sock.on('data', (c: Buffer) => {
				buf = Buffer.concat([buf, c]);
				for (;;) {
					const outer = readTlv(buf, 0);
					if (!outer) break;
					const id = readTlv(outer.value, 0)!;
					const op = readTlv(outer.value, id.end)!;
					buf = buf.subarray(outer.end);
					if (op.tag === 0x60) sock.write(message(1, result(0x61, 0)));
					if (op.tag === 0x63) sock.write(Buffer.concat([message(2, tlv(0x64, octets(`OU=Storage,OU=Servers,${base}`), tlv(0x30))), message(2, tlv(0x64, octets(`OU=Servers,${base}`), tlv(0x30))), message(2, result(0x65, 0))]));
				}
			});
		});
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
		const port = (server.address() as net.AddressInfo).port;
		try {
			const input = parseOuInput({ action: 'list', domain: 'ad.doman.dk', host: 'dc1.ad.doman.dk', fingerprint256: FP, credential: cred });
			const r = await listDomainOus(actor, input as never, async () => ['dc1.ad.doman.dk'], async () => ({ socket: net.connect(port, '127.0.0.1'), fingerprint256: FP }));
			expect(r).toEqual({ units: [{ path: 'Servers', name: 'Servers', depth: 0 }, { path: 'Servers/Storage', name: 'Storage', depth: 1 }], truncated: false });
			expect(audit[0]).toContain('"outcome":"requested"');
			expect(audit[0]).toContain('look up the organizational units of ad.doman.dk on dc1.ad.doman.dk (as Administrator)');
			expect(audit.at(-1)).toContain('"outcome":"ok"');
			expect(audit.join('\n')).not.toContain(PASSWORD);
		} finally {
			server.close();
		}
	});

	it('audits a failed lookup with a sentence and no password', async () => {
		const input = parseOuInput({ action: 'list', domain: 'ad.doman.dk', host: 'dc1.ad.doman.dk', fingerprint256: FP, credential: cred });
		const err = await listDomainOus(actor, input as never, async () => ['dc1.ad.doman.dk'], async () => Promise.reject(new Error(`boom ${PASSWORD}`))).catch((e) => e);
		expect(err).toBeInstanceOf(InputError);
		expect(err.message).toMatch(/Could not connect to dc1.ad.doman.dk/);
		expect(audit.at(-1)).toContain('"outcome":"failed"');
		expect(audit.join('\n')).not.toContain(PASSWORD);
	});
});
