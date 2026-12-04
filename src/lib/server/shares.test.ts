import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { createNfs, createSmb, deleteSmb, InputError, parseNfsInput, parseSmbInput, updateSmb } from './shares.ts';
import { isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, TrueNASError, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import { writeFailure } from './write-routes.ts';

describe('share input', () => {
	it('accepts the basic SMB settings and trims them', () => {
		expect(parseSmbInput({ name: ' scratch ', path: '/mnt/minivault/remora-scratch/', comment: 'test', browsable: false }, 'create')).toEqual({
			name: 'scratch',
			path: '/mnt/minivault/remora-scratch',
			comment: 'test',
			browsable: false
		});
		expect(parseSmbInput({ enabled: false }, 'update')).toEqual({ enabled: false });
	});

	it('refuses advanced or unknown fields instead of ignoring them', () => {
		expect(() => parseSmbInput({ enabled: true, purpose: 'TIMEMACHINE_SHARE' }, 'update')).toThrow(/Not editable here: purpose/);
		expect(() => parseNfsInput({ maproot_user: 'root' }, 'update')).toThrow(InputError);
	});

	it('checks paths, names, networks and hosts', () => {
		expect(() => parseSmbInput({ name: 'x', path: '/etc' }, 'create')).toThrow(/under \/mnt/);
		expect(() => parseSmbInput({ name: 'x', path: '/mnt/vault/../etc' }, 'create')).toThrow(/"\.\."/);
		expect(() => parseSmbInput({ name: 'a/b', path: '/mnt/vault/x' }, 'create')).toThrow(/must not contain/);
		expect(() => parseSmbInput({ name: 'homes', path: '/mnt/vault/x' }, 'create')).toThrow(/reserved/);
		expect(() => parseSmbInput({ path: '/mnt/vault/x' }, 'create')).toThrow(/needs a name/);
		expect(() => parseSmbInput({}, 'update')).toThrow(/Nothing to change/);
		expect(parseNfsInput({ path: '/mnt/minivault/x', networks: ['10.2.1.0/24', 'fd00::/64'], hosts: ['file03', '10.2.1.5'] }, 'create').networks).toEqual([
			'10.2.1.0/24',
			'fd00::/64'
		]);
		expect(() => parseNfsInput({ networks: ['10.2.1.0'] }, 'update')).toThrow(/CIDR/);
		expect(() => parseNfsInput({ networks: ['10.2.1.300/24'] }, 'update')).toThrow(/CIDR/);
		expect(() => parseNfsInput({ hosts: ['bad host'] }, 'update')).toThrow(/host name/);
		expect(() => parseSmbInput({ enabled: 'yes' }, 'update')).toThrow(/true or false/);
		expect(() => parseSmbInput([], 'update')).toThrow(/JSON object/);
	});
});

describe('share writes against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('sharing.smb.create', ([data]) => ({ id: 31, ...(data as object) }));
		server.handlers.set('sharing.smb.update', ([id, data]) => ({ id, ...(data as object) }));
		server.handlers.set('sharing.smb.delete', () => true);
		server.handlers.set('sharing.nfs.create', ([data]) => {
			if ((data as { path: string }).path.endsWith('/missing')) throw new Error('sharingnfs_create.path: This path does not exist.');
			return { id: 7, ...(data as object) };
		});
		conn = new TrueNASConnection({ url: server.url, apiKey: 'write-key', allowInsecureTransport: true, isMethodAllowed: isWriteMethod, allowlistName: 'write', logger: quiet });
		conn.start();
		await conn.waitUntilReady(2000);
		writer = new Writer({ client: conn, authConfigured: true });
		audit = [];
		setAuditSink((l) => audit.push(l));
	});

	afterEach(async () => {
		await conn.stop();
		await server.close();
		setAuditSink((l) => console.log(l));
	});

	it('creates an SMB share with the default purpose and audits it by name', async () => {
		const { result } = await createSmb(writer, actor, parseSmbInput({ name: 'scratch', path: '/mnt/minivault/remora-scratch' }, 'create'));
		expect(result).toMatchObject({ id: 31, name: 'scratch' });
		expect(server.calls.at(-1)).toEqual({
			method: 'sharing.smb.create',
			params: [{ name: 'scratch', path: '/mnt/minivault/remora-scratch', purpose: 'DEFAULT_SHARE' }]
		});
		expect(audit.at(-1)).toContain(`"target":"SMB share 'scratch'"`);
	});

	it('sends only the changed fields on update, and deletes by id', async () => {
		const share = { id: 31, name: 'scratch', path: '/mnt/minivault/remora-scratch' };
		await updateSmb(writer, actor, share, parseSmbInput({ enabled: false }, 'update'));
		expect(server.calls.at(-1)).toEqual({ method: 'sharing.smb.update', params: [31, { enabled: false }] });
		await deleteSmb(writer, actor, share);
		expect(server.calls.at(-1)).toEqual({ method: 'sharing.smb.delete', params: [31] });
		expect(audit.at(-1)).toContain(`"action":"delete SMB share","target":"SMB share 'scratch' (id 31)"`);
	});

	it("passes TrueNAS's validation message back as a 422", async () => {
		const err = await createNfs(writer, actor, parseNfsInput({ path: '/mnt/minivault/missing' }, 'create')).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(TrueNASError);
		const res = writeFailure(err);
		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({ message: 'sharingnfs_create.path: This path does not exist.' });
	});

	it('maps bad input to 400 and refused writes to 503, without calling TrueNAS', async () => {
		const before = server.calls.length;
		expect(writeFailure(new InputError('Path must be under /mnt')).status).toBe(400);
		const off = new Writer({ client: null, authConfigured: true, reason: 'No write key' });
		const refused = await createSmb(off, actor, { name: 'x', path: '/mnt/vault/x' }).catch((e: unknown) => e);
		expect(writeFailure(refused).status).toBe(503);
		expect(server.calls.length).toBe(before);
	});
});
