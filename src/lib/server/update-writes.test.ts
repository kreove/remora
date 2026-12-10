import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { InputError } from './shares.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { installUpdate, parseUpdateInstallInput, toUpdateTarget, updateBlocked, updateRunParams, type UpdateInstallInput, type UpdateTarget } from './update-writes.ts';
import { Writer } from './writer.ts';

const status = (o: Record<string, unknown> = {}) => ({
	code: 'NORMAL',
	error: null,
	update_download_progress: null,
	status: { current_version: { train: 'TrueNAS-SCALE-Goldeye', profile: 'GENERAL' }, new_version: { version: '25.10.9', manifest: {}, release_notes: null, release_notes_url: 'https://example.invalid/notes' } },
	...o
});
const available = [
	{ train: 'TrueNAS-SCALE-Goldeye', version: { version: '25.10.8', manifest: {} } },
	{ train: 'TrueNAS-SCALE-Goldeye', version: { version: '25.10.9', manifest: {} } }
];
const target = (o: Partial<UpdateTarget> = {}): UpdateTarget => ({ code: 'NORMAL', newVersion: '25.10.9', train: 'TrueNAS-SCALE-Goldeye', downloading: false, current: '25.10.8', ...o });
const input = (o: Partial<UpdateInstallInput> = {}): UpdateInstallInput => ({ version: '25.10.9', confirm: '25.10.9', ...o });

describe('parseUpdateInstallInput', () => {
	it('takes a version and the typed version, nothing else', () => {
		expect(parseUpdateInstallInput({ version: ' 25.10.9 ', confirm: ' 25.10.9' })).toEqual({ version: '25.10.9', confirm: '25.10.9' });
		expect(parseUpdateInstallInput({ version: '25.10.9' })).toEqual({ version: '25.10.9', confirm: '' });
	});
	it('refuses reboot, resume, a dataset name, a train and any other field', () => {
		for (const extra of [{ reboot: true }, { resume: true }, { dataset_name: 'x' }, { train: 'TrueNAS-SCALE-Goldeye' }, { force: true }]) {
			expect(() => parseUpdateInstallInput({ version: '25.10.9', ...extra }), JSON.stringify(extra)).toThrow(/Not accepted here/);
		}
	});
	it('refuses a missing or odd version and non-objects', () => {
		for (const v of [undefined, '', ' ', '../x', 'a b', 5, 'x'.repeat(70)]) expect(() => parseUpdateInstallInput({ version: v })).toThrow(/Pick the version/);
		expect(() => parseUpdateInstallInput({ version: '25.10.9', confirm: 3 })).toThrow(/Type the version/);
		expect(() => parseUpdateInstallInput(null)).toThrow(InputError);
		expect(() => parseUpdateInstallInput([])).toThrow(InputError);
	});
});

describe('toUpdateTarget', () => {
	it('reads the offered version, its train from the available list, and whether a download runs', () => {
		expect(toUpdateTarget(status(), available, '25.10.8')).toEqual({ code: 'NORMAL', newVersion: '25.10.9', train: 'TrueNAS-SCALE-Goldeye', downloading: false, current: '25.10.8' });
		expect(toUpdateTarget(status({ update_download_progress: { percent: 40, description: 'Downloading', version: '25.10.9' } }), available).downloading).toBe(true);
		// what file02 reports once the update is downloaded: the object stays, at 100
		expect(toUpdateTarget(status({ update_download_progress: { percent: 100, description: 'Update downloaded.', version: '25.10.9' } }), available).downloading).toBe(false);
		expect(toUpdateTarget(status({ update_download_progress: null }), available).downloading).toBe(false);
	});
	it('has no train when TrueNAS does not list the version, and no version when none is offered', () => {
		expect(toUpdateTarget(status(), [available[0]]).train).toBeNull();
		expect(toUpdateTarget(status({ status: { current_version: {}, new_version: null } }), available).newVersion).toBeNull();
		expect(toUpdateTarget(null, null)).toEqual({ code: 'UNKNOWN', newVersion: null, train: null, downloading: false, current: null });
	});
});

describe('updateBlocked', () => {
	it('allows exactly the version on offer, typed again', () => {
		expect(updateBlocked(input(), target())).toBeNull();
	});
	it('refuses when no update is offered, a different one is, or the typing differs', () => {
		expect(updateBlocked(input(), target({ newVersion: null }))).toMatch(/current/);
		expect(updateBlocked(input({ version: '25.10.8', confirm: '25.10.8' }), target())).toMatch(/now offers 25.10.9, not 25.10.8/);
		expect(updateBlocked(input({ confirm: '' }), target())).toMatch(/Type the version/);
		expect(updateBlocked(input({ confirm: '25.10' }), target())).toMatch(/Type the version/);
	});
	it('refuses when TrueNAS is not in a normal state, an update waits for a restart, a download runs, or the train is unknown', () => {
		expect(updateBlocked(input(), target({ code: 'REBOOT_REQUIRED' }))).toMatch(/waiting for a restart/);
		expect(updateBlocked(input(), target({ code: 'ERROR' }))).toMatch(/error/);
		expect(updateBlocked(input(), target({ code: 'HA_UNAVAILABLE' }))).toMatch(/other controller/);
		expect(updateBlocked(input(), target({ downloading: true }))).toMatch(/already being downloaded/);
		expect(updateBlocked(input(), target({ train: null }))).toMatch(/under a train/);
	});
});

describe('the call', () => {
	it('is the version from its train with reboot false, and nothing else', () => {
		expect(updateRunParams(input(), target())).toEqual([{ train: 'TrueNAS-SCALE-Goldeye', version: '25.10.9', reboot: false }]);
		expect(() => updateRunParams(input(), target({ train: null }))).toThrow(InputError);
	});
});

describe('the allowlist', () => {
	it('lists update.run for writes only and update.available_versions for reads only; the other update methods and a restart stay out', () => {
		expect(isWriteMethod('update.run')).toBe(true);
		expect(isReadMethod('update.run')).toBe(false);
		expect(isReadMethod('update.available_versions')).toBe(true);
		expect(isWriteMethod('update.available_versions')).toBe(false);
		for (const m of ['update.update', 'update.download', 'update.manual', 'update.file', 'system.reboot', 'system.shutdown', 'boot.environment.activate']) expect(isWriteMethod(m), m).toBe(false);
	});
});

describe('installing against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('update.run', () => 9200);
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

	it('sends the one call and audits the job: requested first, then started', async () => {
		const run = await installUpdate(writer, actor, input(), target());
		expect(server.calls.at(-1)).toEqual({ method: 'update.run', params: [{ train: 'TrueNAS-SCALE-Goldeye', version: '25.10.9', reboot: false }] });
		expect(run.jobId).toBe(9200);
		expect(audit.map((l) => JSON.parse(l.slice(8)).outcome)).toEqual(['requested', 'started']);
		expect(audit.at(-1)).toContain('install TrueNAS 25.10.9 (now 25.10.8) from train TrueNAS-SCALE-Goldeye, restart not requested');
	});

	it('does not send anything when the audit log cannot be written', async () => {
		setAuditSink(() => {
			throw new Error('disk full');
		});
		const before = server.calls.length;
		await expect(installUpdate(writer, actor, input(), target())).rejects.toThrow();
		expect(server.calls.length).toBe(before);
	});

	it('is refused on the read connection', async () => {
		const read = new TrueNASConnection({ url: server.url, apiKey: 'write-key', allowInsecureTransport: true, isMethodAllowed: isReadMethod, allowlistName: 'read', logger: quiet });
		read.start();
		await read.waitUntilReady(2000);
		await expect(read.call('update.run', [{ reboot: true }] as never)).rejects.toThrow(/not on the read allowlist/);
		await read.stop();
	});
});
