import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { passphraseProblem } from '../encryption.ts';
import { setAuditSink } from './audit.ts';
import type { DatasetDetail } from '../datasets.ts';
import { toDatasetDetail } from './datasets.ts';
import { encryptionBlocked, parseEncryptionInput, runEncryption, type EncryptionContext, type EncryptionInput, type JobOutcome } from './encryption-writes.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const NAME = 'tank/secret';

function dataset(over: Record<string, unknown> = {}, detailOver: Partial<DatasetDetail> = {}): DatasetDetail {
	const raw = {
		name: NAME,
		type: 'FILESYSTEM',
		encrypted: true,
		locked: false,
		encryption_root: NAME,
		key_format: { parsed: 'passphrase', rawvalue: 'passphrase', value: 'PASSPHRASE' },
		encryption_algorithm: { parsed: 'aes-256-gcm', rawvalue: 'aes-256-gcm', value: 'AES-256-GCM' },
		key_loaded: true,
		available: { parsed: 1 },
		...over
	};
	return { ...toDatasetDetail({ raw, children: 0, snapshots: 0, attachments: [] }), ...detailOver };
}

const ctx = (target: DatasetDetail | null = dataset(), over: Partial<EncryptionContext> = {}): EncryptionContext => ({ target, uses: { usedBy: [], unknown: [] }, ...over });
const lock: EncryptionInput = { action: 'dataset-lock', name: NAME };
const unlock: EncryptionInput = { action: 'dataset-unlock', name: NAME, passphrase: 'correct horse' };

describe('passphrase', () => {
	it('wants 8 to 512 bytes of printable text, counting characters the way a person does', () => {
		expect(passphraseProblem('correct horse')).toBeNull();
		expect(passphraseProblem('åååååååå')).toBeNull(); // 8 characters, 16 bytes
		expect(passphraseProblem('short')).toMatch(/at least 8 characters \(it has 5\)/);
		expect(passphraseProblem('a\nb12345678')).toMatch(/control characters/);
		expect(passphraseProblem('x'.repeat(513))).toMatch(/longer than 512/);
		expect(passphraseProblem(undefined)).toMatch(/Type a passphrase/);
	});
});

describe('what the dataset says about its encryption', () => {
	it('is read from the query: root, key format, algorithm and whether the key is loaded', () => {
		const d = dataset();
		expect(d.encrypted).toBe(true);
		expect(d.encryption).toEqual({ root: NAME, keyFormat: 'PASSPHRASE', algorithm: 'AES-256-GCM', keyLoaded: true });
		expect(dataset({ encrypted: false }).encryption).toBeNull();
		expect(dataset({ locked: true, key_loaded: false }).locked).toBe(true);
	});
});

describe('input', () => {
	it('locks with the name typed, unlocks with a passphrase, never a pool or a system dataset, nothing else', () => {
		expect(parseEncryptionInput({ action: 'dataset-lock', name: NAME, confirm: NAME })).toEqual(lock);
		expect(() => parseEncryptionInput({ action: 'dataset-lock', name: NAME })).toThrow(/Type the dataset name/);
		expect(parseEncryptionInput({ action: 'dataset-unlock', name: NAME, passphrase: 'correct horse' })).toEqual(unlock);
		expect(() => parseEncryptionInput({ action: 'dataset-unlock', name: NAME })).toThrow(/Type the passphrase/);
		expect(() => parseEncryptionInput({ action: 'dataset-unlock', name: NAME, passphrase: '' })).toThrow(/Type the passphrase/);
		expect(() => parseEncryptionInput({ action: 'dataset-lock', name: 'tank', confirm: 'tank' })).toThrow(/never locks or unlocks a pool/);
		expect(() => parseEncryptionInput({ action: 'dataset-lock', name: 'tank/.system', confirm: 'tank/.system' })).toThrow(/system datasets/);
		expect(() => parseEncryptionInput({ action: 'dataset-lock', name: NAME, confirm: NAME, force_umount: true })).toThrow(/Not accepted here: force_umount/);
		expect(() => parseEncryptionInput({ action: 'dataset-unlock', name: NAME, passphrase: 'correct horse', recursive: true })).toThrow(/Not accepted here: recursive/);
		for (const extra of ['key', 'key_file', 'force']) expect(() => parseEncryptionInput({ action: 'dataset-unlock', name: NAME, passphrase: 'correct horse', [extra]: true })).toThrow(new RegExp(`Not accepted here: ${extra}`));
		expect(() => parseEncryptionInput({ action: 'dataset-change-key', name: NAME })).toThrow(/Unknown encryption action/);
		expect(() => parseEncryptionInput({ name: NAME })).toThrow(/Unknown encryption action/);
	});
});

describe('checks', () => {
	it('locks an unlocked passphrase encryption root that nothing uses', () => {
		expect(encryptionBlocked(lock, ctx())).toBeNull();
	});

	it('refuses to lock what is in use, could not be checked, is locked, or is not its own encryption root', () => {
		expect(encryptionBlocked(lock, ctx(null))).toMatch(/does not exist/);
		expect(encryptionBlocked(lock, ctx(dataset({ type: 'VOLUME' })))).toMatch(/Only filesystems/);
		expect(encryptionBlocked(lock, ctx(dataset({ encrypted: false })))).toMatch(/not encrypted/);
		expect(encryptionBlocked(lock, ctx(dataset({ locked: true })))).toMatch(/locked already/);
		expect(encryptionBlocked(lock, ctx(dataset({ encryption_root: 'tank' })))).toMatch(/takes its key from tank. Lock that one/);
		expect(encryptionBlocked(lock, ctx(dataset({ key_format: { value: 'HEX' } })))).toMatch(/key, not a passphrase/);
		expect(encryptionBlocked(lock, ctx(dataset({}, { attachments: [{ type: 'NFS Share', names: ['/mnt/tank/secret'] }] })))).toMatch(/in use: nfs share/);
		expect(encryptionBlocked(lock, ctx(dataset({}, { app_holds: [{ app: 'plex' } as never] })))).toMatch(/Apps mount it: plex/);
		expect(encryptionBlocked(lock, ctx(dataset(), { uses: { usedBy: ['iSCSI extent disk1'], unknown: [] } }))).toMatch(/iSCSI extent disk1/);
		expect(encryptionBlocked(lock, ctx(dataset(), { uses: { usedBy: [], unknown: ['S3'] } }))).toMatch(/Could not check whether S3/);
	});

	it('unlocks only a locked passphrase encryption root, whatever else uses the folder', () => {
		const locked = dataset({ locked: true, key_loaded: false });
		expect(encryptionBlocked(unlock, ctx(locked))).toBeNull();
		expect(encryptionBlocked(unlock, ctx(dataset()))).toMatch(/is not locked/);
		expect(encryptionBlocked(unlock, ctx(dataset({ locked: true, encryption_root: 'tank' })))).toMatch(/Unlock that one/);
		expect(encryptionBlocked(unlock, ctx(dataset({ locked: true, key_format: { value: 'RAW' } })))).toMatch(/key, not a passphrase/);
		expect(encryptionBlocked(unlock, ctx(dataset({ encrypted: false })))).toMatch(/not encrypted/);
	});
});

describe('allowlist', () => {
	it('lists lock and unlock as write methods only, and not the other key methods', () => {
		for (const m of ['pool.dataset.lock', 'pool.dataset.unlock']) {
			expect(isWriteMethod(m)).toBe(true);
			expect(isReadMethod(m)).toBe(false);
		}
		for (const m of ['pool.dataset.change_key', 'pool.dataset.export_key', 'pool.dataset.export_keys', 'pool.dataset.inherit_parent_encryption_properties', 'pool.export_keys']) expect(isWriteMethod(m)).toBe(false);
	});
});

describe('sending', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];
	const ok = (result: unknown = true): Promise<JobOutcome> => Promise.resolve({ state: 'SUCCESS', error: null, result });

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('pool.dataset.lock', () => 41);
		server.handlers.set('pool.dataset.unlock', () => 42);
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

	it('locks with the name and no force, and audits the dataset', async () => {
		await runEncryption(writer, actor, lock, () => ok());
		expect(server.calls.filter((c) => c.method === 'pool.dataset.lock')).toEqual([{ method: 'pool.dataset.lock', params: [NAME, { force_umount: false }] }]);
		expect(audit.at(0)).toContain(`"target":"lock dataset ${NAME}","outcome":"requested"`);
	});

	it('unlocks with the one passphrase and nothing else, and keeps the passphrase out of the audit log', async () => {
		await runEncryption(writer, actor, unlock, () => ok({ unlocked: [NAME], failed: {} }));
		expect(server.calls.filter((c) => c.method === 'pool.dataset.unlock')).toEqual([{ method: 'pool.dataset.unlock', params: [NAME, { datasets: [{ name: NAME, passphrase: 'correct horse' }] }] }]);
		expect(audit.join('\n')).not.toContain('correct horse');
		expect(audit.at(0)).toContain(`unlock dataset ${NAME}`);
	});

	it('says so when TrueNAS did not unlock it, without repeating the passphrase', async () => {
		const failed = { failed: { [NAME]: { error: 'Invalid Key correct horse', skipped: [] } }, unlocked: [] };
		const err = await runEncryption(writer, actor, unlock, () => ok(failed)).catch((e: Error) => e);
		expect((err as Error).message).toMatch(/Invalid Key/);
		expect((err as Error).message).not.toContain('correct horse');
		// TrueNAS ended the job SUCCESS, so the audit log is told what really happened
		const last = JSON.parse(audit.at(-1)!.slice(8));
		expect(last).toMatchObject({ method: 'pool.dataset.unlock', outcome: 'failed', jobId: 42, error: 'Invalid Key …' });
		expect(audit.join('\n')).not.toContain('correct horse');
		const jobFailed = await runEncryption(writer, actor, unlock, () => Promise.resolve({ state: 'FAILED', error: 'nope correct horse', result: null })).catch((e: Error) => e);
		expect((jobFailed as Error).message).toBe('nope …');
	});

	it('reports a failed lock job', async () => {
		const err = await runEncryption(writer, actor, lock, () => Promise.resolve({ state: 'FAILED', error: 'device busy', result: null })).catch((e: Error) => e);
		expect((err as Error).message).toBe('device busy');
	});
});
