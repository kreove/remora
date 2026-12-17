/**
 * A very small LDAP client, only what listing the organizational units of an Active Directory domain needs (user's request 2026-12-17): connect over LDAPS, check that the
 * domain controller presents the certificate the person confirmed, bind with the administrator's login (simple bind), run ONE search for objects of class
 * `organizationalUnit` asking for no attributes (only their names come back), unbind. Nothing is ever added, changed or deleted, and no other search is made.
 *
 * The login goes over the wire only after the TLS handshake finished and the peer's SHA-256 fingerprint matched the pinned one; it is never stored or logged, and no
 * error text this file makes contains it. LDAP's BER encoding is done by hand (a few dozen lines) so there is no dependency to trust with a password.
 */
import tls from 'node:tls';
import { isIP } from 'node:net';
import type { Duplex } from 'node:stream';

export class LdapError extends Error {}

// --- BER ---------------------------------------------------------------------------------------

function length(n: number): Buffer {
	if (n < 0x80) return Buffer.from([n]);
	const bytes: number[] = [];
	for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
	return Buffer.from([0x80 | bytes.length, ...bytes]);
}
export const tlv = (tag: number, ...parts: Buffer[]): Buffer => {
	const body = Buffer.concat(parts);
	return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};
export function integer(n: number): Buffer {
	const bytes: number[] = [];
	let v = n;
	do {
		bytes.unshift(v & 0xff);
		v = Math.floor(v / 256);
	} while (v > 0);
	if (bytes[0]! & 0x80) bytes.unshift(0);
	return tlv(0x02, Buffer.from(bytes));
}
const bool = (b: boolean) => tlv(0x01, Buffer.from([b ? 0xff : 0]));
export const octets = (s: string) => tlv(0x04, Buffer.from(s, 'utf8'));
export const enumerated = (n: number) => tlv(0x0a, Buffer.from([n]));

const message = (id: number, op: Buffer) => tlv(0x30, integer(id), op);

export function bindRequest(id: number, name: string, password: string): Buffer {
	return message(id, tlv(0x60, integer(3), octets(name), tlv(0x80, Buffer.from(password, 'utf8'))));
}

/** Search the whole tree below `base` for organizational units, asking for no attributes (`1.1`). */
export function searchOuRequest(id: number, base: string, sizeLimit: number, timeLimit: number): Buffer {
	const filter = tlv(0xa3, octets('objectClass'), octets('organizationalUnit'));
	return message(id, tlv(0x63, octets(base), enumerated(2), enumerated(0), integer(sizeLimit), integer(timeLimit), bool(false), filter, tlv(0x30, octets('1.1'))));
}

export const unbindRequest = (id: number) => message(id, tlv(0x42));

interface Tlv {
	tag: number;
	value: Buffer;
	end: number;
}
/** Reads one TLV at `at`, or null when the buffer ends inside it. Throws on a length too big to be real. */
export function readTlv(buf: Buffer, at: number): Tlv | null {
	if (at + 2 > buf.length) return null;
	const tag = buf[at]!;
	let len = buf[at + 1]!;
	let p = at + 2;
	if (len & 0x80) {
		const n = len & 0x7f;
		if (n === 0 || n > 4) throw new LdapError('The domain controller sent something that is not LDAP.');
		if (p + n > buf.length) return null;
		len = 0;
		for (let i = 0; i < n; i++) len = len * 256 + buf[p + i]!;
		p += n;
	}
	if (len > 16 * 1024 * 1024) throw new LdapError('The domain controller sent something that is not LDAP.');
	if (p + len > buf.length) return null;
	return { tag, value: buf.subarray(p, p + len), end: p + len };
}

const intOf = (b: Buffer) => b.reduce((acc, x) => acc * 256 + x, 0);

export interface LdapResponse {
	id: number;
	/** 1 = bind response, entry = search entry, done = search done, ref = a referral (ignored). */
	kind: 'bind' | 'entry' | 'done' | 'ref' | 'other';
	code?: number;
	message?: string;
	dn?: string;
}

export function parseResponse(frame: Buffer): LdapResponse {
	const outer = readTlv(frame, 0);
	if (!outer || outer.tag !== 0x30) throw new LdapError('The domain controller sent something that is not LDAP.');
	const idTlv = readTlv(outer.value, 0);
	const op = idTlv && readTlv(outer.value, idTlv.end);
	if (!idTlv || !op) throw new LdapError('The domain controller sent something that is not LDAP.');
	const id = intOf(idTlv.value);
	const result = (kind: 'bind' | 'done'): LdapResponse => {
		const code = readTlv(op.value, 0);
		const matched = code && readTlv(op.value, code.end);
		const diag = matched && readTlv(op.value, matched.end);
		return { id, kind, code: code ? intOf(code.value) : -1, message: diag ? diag.value.toString('utf8') : '' };
	};
	if (op.tag === 0x61) return result('bind');
	if (op.tag === 0x65) return result('done');
	if (op.tag === 0x64) {
		const dn = readTlv(op.value, 0);
		return { id, kind: 'entry', dn: dn ? dn.value.toString('utf8') : '' };
	}
	if (op.tag === 0x73) return { id, kind: 'ref' };
	return { id, kind: 'other' };
}

// --- connection --------------------------------------------------------------------------------

/** What a connection gives back: the stream and the peer's SHA-256 fingerprint, read after the handshake and before anything is sent. */
export interface LdapChannel {
	socket: Duplex;
	fingerprint256: string;
}
export type OpenChannel = (host: string, port: number) => Promise<LdapChannel>;

export const normalizeFingerprint = (f: string) => f.replace(/[^0-9a-fA-F]/g, '').toUpperCase();

export const openTlsChannel: OpenChannel = (host, port) =>
	new Promise((resolve, reject) => {
		const socket = tls.connect({ host, port, servername: isIP(host) ? undefined : host, rejectUnauthorized: false, timeout: 10_000 }, () => {
			socket.setTimeout(0);
			resolve({ socket, fingerprint256: socket.getPeerCertificate().fingerprint256 ?? '' });
		});
		socket.once('timeout', () => socket.destroy(new Error('timed out')));
		socket.once('error', reject);
	});

/** The certificate a domain controller presents on its LDAPS port, read before any login is sent. */
export async function readLdapsCertificate(host: string, port: number): Promise<{ fingerprint256: string; subject: string; issuer: string; validFrom: string; validTo: string }> {
	return new Promise((resolve, reject) => {
		const socket = tls.connect({ host, port, servername: isIP(host) ? undefined : host, rejectUnauthorized: false, timeout: 10_000 }, () => {
			const c = socket.getPeerCertificate();
			socket.end();
			const fmt = (o: object | undefined) =>
				Object.entries(o ?? {})
					.flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((x) => `${k}=${String(x)}`))
					.join(', ');
			resolve({ fingerprint256: c.fingerprint256, subject: fmt(c.subject), issuer: fmt(c.issuer), validFrom: c.valid_from, validTo: c.valid_to });
		});
		socket.once('timeout', () => socket.destroy(new Error('timed out')));
		socket.once('error', reject);
	});
}

export interface ListOusOptions {
	host: string;
	port: number;
	/** The SHA-256 fingerprint the person confirmed. */
	fingerprint256: string;
	/** `DC=ad,DC=example,DC=com`. */
	baseDn: string;
	bindName: string;
	password: string;
	timeoutMs?: number;
	connect?: OpenChannel;
}

export interface ListOusResult {
	/** Distinguished names of the organizational units found. */
	dns: string[];
	/** True when the server stopped at its size limit. */
	truncated: boolean;
}

const SIZE_LIMIT = 2000;
const BIND_ID = 1;
const SEARCH_ID = 2;

/** LDAP result codes worth a plain sentence. */
function describeCode(code: number, message: string | undefined): string {
	if (code === 49) return 'The domain controller did not accept the administrator name or password.';
	if (code === 50) return 'That account may not read the directory.';
	if (code === 48 || code === 8 || code === 13) return 'The domain controller wants a stronger sign-in than this lookup can give.';
	if (code === 32) return 'The domain controller does not have that domain.';
	return `The domain controller answered with LDAP error ${code}${message ? ` (${message.replace(/\s+/g, ' ').slice(0, 120)})` : ''}.`;
}

/** Binds and lists the OUs. Every error is a LdapError with a sentence for the person; the password is never in one. */
export async function listOrganizationalUnits(opts: ListOusOptions): Promise<ListOusResult> {
	const timeoutMs = opts.timeoutMs ?? 30_000;
	let channel: LdapChannel;
	try {
		channel = await (opts.connect ?? openTlsChannel)(opts.host, opts.port);
	} catch {
		throw new LdapError(`Could not connect to ${opts.host} on port ${opts.port} (LDAPS).`);
	}
	const { socket } = channel;
	if (normalizeFingerprint(channel.fingerprint256) !== normalizeFingerprint(opts.fingerprint256) || !normalizeFingerprint(opts.fingerprint256)) {
		socket.destroy();
		throw new LdapError('The domain controller now presents a different certificate than the one you confirmed. Nothing was sent. Look up the certificate again.');
	}
	return new Promise<ListOusResult>((resolve, reject) => {
		let buf = Buffer.alloc(0);
		const dns: string[] = [];
		let settled = false;
		const finish = (err: Error | null, value?: ListOusResult) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			try {
				if (!err) socket.write(unbindRequest(3));
			} catch {
				// closing anyway
			}
			socket.destroy();
			if (err) reject(err);
			else resolve(value!);
		};
		const timer = setTimeout(() => finish(new LdapError('The domain controller did not answer in time.')), timeoutMs);
		socket.on('error', () => finish(new LdapError('The connection to the domain controller broke.')));
		socket.on('close', () => finish(new LdapError('The domain controller closed the connection.')));
		socket.on('data', (chunk: Buffer) => {
			try {
				buf = Buffer.concat([buf, chunk]);
				if (buf.length > 64 * 1024 * 1024) throw new LdapError('The domain controller sent too much.');
				for (;;) {
					if (buf.length && buf[0] !== 0x30) throw new LdapError('The domain controller sent something that is not LDAP.');
					const frame = readTlv(buf, 0);
					if (!frame) break;
					const r = parseResponse(buf.subarray(0, frame.end));
					buf = buf.subarray(frame.end);
					if (r.kind === 'bind' && r.id === BIND_ID) {
						if (r.code !== 0) throw new LdapError(describeCode(r.code ?? -1, r.message));
						socket.write(searchOuRequest(SEARCH_ID, opts.baseDn, SIZE_LIMIT, 20));
					} else if (r.kind === 'entry' && r.dn) dns.push(r.dn);
					else if (r.kind === 'done' && r.id === SEARCH_ID) {
						if (r.code === 4) return finish(null, { dns, truncated: true });
						if (r.code !== 0) throw new LdapError(describeCode(r.code ?? -1, r.message));
						return finish(null, { dns, truncated: false });
					}
				}
			} catch (err) {
				finish(err instanceof LdapError ? err : new LdapError('The domain controller sent something that is not LDAP.'));
			}
		});
		try {
			socket.write(bindRequest(BIND_ID, opts.bindName, opts.password));
		} catch {
			finish(new LdapError('The connection to the domain controller broke.'));
		}
	});
}
