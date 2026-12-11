/**
 * The TrueNAS servers an admin added on the Servers page (REMORA_SERVERS_FILE, on the persistent volume, mode 0600). The server
 * from the environment is not in here: it is always there and is edited with the deployment, not the page.
 *
 * Each server has a read-only API key and, if changes are wanted there, a second key for the scoped write user. Like the SMTP
 * password, the keys are write-only: they can be set or replaced, never read back by the page (`view()` says only whether a write
 * key exists). Every change is audited the way a TrueNAS write is (`requested` first, refused if the audit log can't be written,
 * then `ok` or `failed`); the audit target names the server and what changed, never a key.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { slugifyServerName, validStoredId } from '../servers.ts';
import { audit, AuditUnavailable } from './audit.ts';
import { ConfigError, normalizeFingerprint, normalizeHost } from './truenas/config.ts';
import type { Actor } from './writer.ts';

export class ServersError extends Error {
	override name = 'ServersError';
}

/** A server as kept on disk, keys included. Never leaves the server process. */
export interface StoredServer {
	id: string;
	name: string;
	/** Host name or IP, optionally with ":port". */
	host: string;
	/** SHA-256 of the box's certificate ("AB:CD:…"), or empty: then the certificate must chain to a trusted authority. */
	fingerprint: string;
	readKey: string;
	writeKey: string | null;
}

/** What the page may see: everything but the keys. */
export interface ServerView {
	id: string;
	name: string;
	host: string;
	fingerprint: string;
	hasWriteKey: boolean;
}

export interface AddInput {
	name: string;
	id?: string;
	host: string;
	fingerprint?: string;
	readKey: string;
	writeKey?: string | null;
}

export interface UpdateInput {
	name?: string;
	host?: string;
	fingerprint?: string;
	readKey?: string;
	/** A new write key, or `null` to remove it. */
	writeKey?: string | null;
}

export const MAX_SERVERS = 20;
const MAX_NAME = 40;
const KEY = /^[^\s]{10,500}$/;

function name(v: unknown): string {
	const n = typeof v === 'string' ? v.trim() : '';
	if (!n || n.length > MAX_NAME || /[\u0000-\u001f\u007f<>]/.test(n)) throw new ServersError(`The name is 1 to ${MAX_NAME} characters of plain text.`);
	return n;
}

function host(v: unknown): string {
	try {
		const h = normalizeHost(typeof v === 'string' ? v : '');
		if (!h || h.length > 253 || !/^([A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])(:\d{1,5})?$/.test(h)) throw new ServersError('The host is a name or an IP address, like nas2 or 10.0.0.5.');
		return h;
	} catch (err) {
		if (err instanceof ConfigError) throw new ServersError('The host is a name or an IP address, like nas2 or 10.0.0.5. Remora only connects over TLS, so leave out http:// and ws://.');
		throw err;
	}
}

function fingerprint(v: unknown): string {
	if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) return '';
	try {
		return normalizeFingerprint(String(v));
	} catch (err) {
		throw new ServersError('The certificate fingerprint is a SHA-256 value (64 hex digits), or empty.');
	}
}

function key(v: unknown, what: string): string {
	if (typeof v !== 'string' || !KEY.test(v.trim())) throw new ServersError(`The ${what} is the API key text from TrueNAS (no spaces).`);
	return v.trim();
}

/** The fields of a new server that are not keys, checked. The id comes from the name unless one is given. */
export function parseServerFields(raw: unknown, allowed: readonly string[] = ['name', 'id', 'host', 'fingerprint'], allowMain = false): Pick<StoredServer, 'id' | 'name' | 'host' | 'fingerprint'> {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ServersError('Expected a JSON object.');
	const b = raw as Record<string, unknown>;
	const extra = Object.keys(b).filter((k) => !allowed.includes(k));
	if (extra.length) throw new ServersError(`Not accepted here: ${extra.join(', ')}.`);
	const n = name(b.name);
	const explicit = typeof b.id === 'string' && b.id.trim() !== '';
	const id = explicit ? (b.id as string).trim() : slugifyServerName(n);
	// the main server's id is only ever asked for, never made up from a name
	if ((!explicit && id === 'primary') || !validStoredId(id, allowMain)) throw new ServersError('The id is lower case letters, digits and dashes, starting with a letter (it appears in the address), and not one Remora already uses.');
	return { id, name: n, host: host(b.host), fingerprint: fingerprint(b.fingerprint) };
}

/** The new server from the page's fields, checked. The id comes from the name unless one is given. `allowMain`: the id `primary` is possible (the deployment has no server of its own). */
export function parseAdd(raw: unknown, allowMain = false): StoredServer {
	const fields = parseServerFields(raw, ['name', 'id', 'host', 'fingerprint', 'readKey', 'writeKey'], allowMain);
	const b = raw as Record<string, unknown>;
	return { ...fields, readKey: key(b.readKey, 'read key'), writeKey: b.writeKey ? key(b.writeKey, 'write key') : null };
}

export function parseUpdate(raw: unknown): UpdateInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ServersError('Expected a JSON object.');
	const b = raw as Record<string, unknown>;
	const extra = Object.keys(b).filter((k) => !['id', 'name', 'host', 'fingerprint', 'readKey', 'writeKey'].includes(k));
	if (extra.length) throw new ServersError(`Not accepted here: ${extra.join(', ')}.`);
	const out: UpdateInput = {};
	if (b.name !== undefined) out.name = name(b.name);
	if (b.host !== undefined) out.host = host(b.host);
	if (b.fingerprint !== undefined) out.fingerprint = fingerprint(b.fingerprint);
	if (b.readKey !== undefined && b.readKey !== '') out.readKey = key(b.readKey, 'read key');
	// writeKey: a text sets it, null removes it, left out (or empty text) keeps it
	if (b.writeKey === null) out.writeKey = null;
	else if (typeof b.writeKey === 'string' && b.writeKey !== '') out.writeKey = key(b.writeKey, 'write key');
	return out;
}

interface FileShape {
	version: 1;
	servers: StoredServer[];
}

export class ServersStore {
	readonly file: string;
	#servers: StoredServer[] = [];
	#problem: string | null = null;
	#chain: Promise<unknown> = Promise.resolve();
	#listeners: Array<() => void> = [];

	private constructor(file: string) {
		this.file = file;
	}

	static async open(file: string, log: (message: string) => void = () => {}): Promise<ServersStore> {
		const store = new ServersStore(path.resolve(file));
		let text: string;
		try {
			text = await readFile(store.file, 'utf8');
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') return store;
			store.#problem = `The servers file can't be read (${(err as Error).message}); added servers are not connected until that is fixed.`;
			log(store.#problem);
			return store;
		}
		try {
			const raw = JSON.parse(text) as Partial<FileShape>;
			if (raw.version !== 1 || !Array.isArray(raw.servers)) throw new Error('unknown version');
			const seen = new Set<string>();
			for (const s of raw.servers) {
				const one = parseAdd({ id: s?.id, name: s?.name, host: s?.host, fingerprint: s?.fingerprint, readKey: s?.readKey, writeKey: s?.writeKey }, true);
				if (seen.has(one.id)) throw new Error(`"${one.id}" is listed twice`);
				seen.add(one.id);
				store.#servers.push(one);
			}
		} catch (err) {
			store.#servers = [];
			store.#problem = `The servers file isn't valid (${(err as Error).message}); added servers are not connected until it is fixed or removed.`;
			log(store.#problem);
		}
		return store;
	}

	get problem(): string | null {
		return this.#problem;
	}

	/** With keys: for the connections only. */
	list(): readonly StoredServer[] {
		return this.#servers;
	}

	view(): ServerView[] {
		return this.#servers.map((s) => ({ id: s.id, name: s.name, host: s.host, fingerprint: s.fingerprint, hasWriteKey: s.writeKey !== null }));
	}

	/** Called after every change that was saved. */
	onChange(listener: () => void): void {
		this.#listeners.push(listener);
	}

	async #persist(next: StoredServer[]): Promise<void> {
		const body: FileShape = { version: 1, servers: next };
		await mkdir(path.dirname(this.file), { recursive: true });
		const tmp = `${this.file}.${process.pid}.tmp`;
		await writeFile(tmp, JSON.stringify(body, null, 2) + '\n', { mode: 0o600 });
		await rename(tmp, this.file);
	}

	/** Audits, applies and saves one change; throws ServersError when it was not made. */
	#change(actor: Actor, target: string, apply: (current: StoredServer[]) => StoredServer[]): Promise<void> {
		const run = this.#chain.then(async () => {
			if (this.#problem) throw new ServersError(`Not changed: ${this.#problem}`);
			const next = apply(this.#servers);
			const base = { user: actor, method: 'remora.settings', action: 'change servers', target };
			try {
				audit({ ...base, outcome: 'requested' });
			} catch (err) {
				if (err instanceof AuditUnavailable) throw new ServersError(`Not changed: ${err.message}`);
				throw err;
			}
			try {
				await this.#persist(next);
			} catch (err) {
				try {
					audit({ ...base, outcome: 'failed', error: (err as Error).message });
				} catch {
					// still on stdout
				}
				throw new ServersError(`Not changed: the servers file can't be written (${(err as Error).message}).`);
			}
			this.#servers = next;
			try {
				audit({ ...base, outcome: 'ok' });
			} catch {
				// still on stdout; the change is made
			}
			for (const l of this.#listeners) l();
		});
		this.#chain = run.catch(() => {});
		return run;
	}

	/** `reservedHosts`: hosts already in use elsewhere (the server from the environment). */
	add(actor: Actor, server: StoredServer, reservedHosts: readonly string[] = []): Promise<void> {
		return this.#change(actor, `server ${server.id} added (${server.host}${server.writeKey ? ', with a write key' : ', read-only'})`, (current) => {
			if (current.length >= MAX_SERVERS) throw new ServersError(`At most ${MAX_SERVERS} servers.`);
			if (current.some((s) => s.id === server.id)) throw new ServersError(`There is already a server with the id "${server.id}".`);
			if (current.some((s) => s.host.toLowerCase() === server.host.toLowerCase()) || reservedHosts.some((h) => h.toLowerCase() === server.host.toLowerCase())) throw new ServersError(`${server.host} is already in the list.`);
			return [...current, server];
		});
	}

	update(actor: Actor, id: string, changes: UpdateInput, reservedHosts: readonly string[] = []): Promise<void> {
		const labels: string[] = [];
		if (changes.name !== undefined) labels.push('name');
		if (changes.host !== undefined) labels.push('host');
		if (changes.fingerprint !== undefined) labels.push('certificate fingerprint');
		if (changes.readKey !== undefined) labels.push('read key replaced');
		if (changes.writeKey === null) labels.push('write key removed');
		else if (changes.writeKey !== undefined) labels.push('write key set');
		return this.#change(actor, `server ${id}: ${labels.join(', ') || 'no change'}`, (current) => {
			const old = current.find((s) => s.id === id);
			if (!old) throw new ServersError('That server is no longer in the list.');
			if (labels.length === 0) throw new ServersError('Nothing to change.');
			const merged: StoredServer = {
				...old,
				...(changes.name !== undefined ? { name: changes.name } : {}),
				...(changes.host !== undefined ? { host: changes.host } : {}),
				...(changes.fingerprint !== undefined ? { fingerprint: changes.fingerprint } : {}),
				...(changes.readKey !== undefined ? { readKey: changes.readKey } : {}),
				...(changes.writeKey !== undefined ? { writeKey: changes.writeKey } : {})
			};
			if (current.some((s) => s.id !== id && s.host.toLowerCase() === merged.host.toLowerCase()) || reservedHosts.some((h) => h.toLowerCase() === merged.host.toLowerCase())) throw new ServersError(`${merged.host} is already in the list.`);
			return current.map((s) => (s.id === id ? merged : s));
		});
	}

	remove(actor: Actor, id: string): Promise<void> {
		return this.#change(actor, `server ${id} removed`, (current) => {
			if (!current.some((s) => s.id === id)) throw new ServersError('That server is no longer in the list.');
			return current.filter((s) => s.id !== id);
		});
	}
}
