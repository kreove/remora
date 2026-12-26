import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CertChoices } from '../cert-switch.ts';
import type { CertificateRow } from '../network.ts';
import { setAuditSink } from './audit.ts';
import { certBlocked, parseCertInput, runIssue, runUse, waitForJob, type CertContext, type IssueInput, type JobOutcome, type UseEnv, type UseTiming } from './certificate-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const DAY = 86_400_000;
const SHA1 = 'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD';
const SHA256 = '11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00';

function cert(over: Partial<CertificateRow> = {}): CertificateRow {
	return {
		id: 2,
		name: 'web',
		kind: 'certificate',
		commonName: 'file03.ad.doman.dk',
		san: ['DNS:file03.ad.doman.dk'],
		key: 'RSA 2048',
		validFrom: NOW - DAY,
		validUntil: NOW + 80 * DAY,
		expired: false,
		daysLeft: 80,
		fingerprint: SHA1,
		acmeUri: 'https://acme-v02.api.letsencrypt.org/directory',
		renewDays: 10,
		usedByUi: false,
		...over
	};
}

const PROD = 'https://acme-v02.api.letsencrypt.org/directory';
const STAGING = 'https://acme-staging-v02.api.letsencrypt.org/directory';

function choices(over: Partial<CertChoices> = {}): CertChoices {
	return {
		authenticators: [{ id: 7, name: 'cloudflare' }],
		directories: [
			{ uri: PROD, label: "Let's Encrypt Production Directory", staging: false },
			{ uri: STAGING, label: "Let's Encrypt Staging Directory", staging: true }
		],
		host: 'file03.ad.doman.dk',
		hostIsName: true,
		canSwitch: true,
		cannotSwitchWhy: null,
		suggestedName: 'x',
		termsUrl: 'https://letsencrypt.org/repository/',
		...over
	};
}

const ctx = (over: Partial<CertContext> = {}): CertContext => ({ certificates: [cert({ id: 1, name: 'truenas_default', acmeUri: null, usedByUi: true, commonName: 'localhost', san: ['DNS:localhost'] }), cert()], choices: choices(), now: NOW, ...over });

const issue = (over: Record<string, unknown> = {}) => parseCertInput({ action: 'cert-issue', name: 'fresh', domains: ['file03.ad.doman.dk'], authenticator: 7, directory: PROD, acceptTerms: true, ...over }) as IssueInput;

describe('parseCertInput', () => {
	it('reads an issue and a use request, lower-casing and de-duplicating names', () => {
		expect(issue({ domains: ['File03.ad.doman.dk', 'file03.ad.doman.dk', ' nas.doman.dk '] })).toEqual({ action: 'cert-issue', name: 'fresh', domains: ['file03.ad.doman.dk', 'nas.doman.dk'], authenticator: 7, directory: PROD, acceptTerms: true });
		expect(parseCertInput({ action: 'cert-use', id: 2, confirm: 'web' })).toEqual({ action: 'cert-use', id: 2, confirm: 'web' });
	});
	it('wants the terms accepted and refuses every key it does not know', () => {
		expect(() => issue({ acceptTerms: false })).toThrow(/terms/);
		expect(() => parseCertInput({ action: 'cert-issue', name: 'a', domains: [], authenticator: 1, directory: PROD })).toThrow(/terms/);
		for (const key of ['privatekey', 'certificate', 'force', 'script', 'dns_mapping', 'ui_port', 'ui_address', 'key_length', 'renew_days']) {
			expect(() => issue({ [key]: 'x' })).toThrow(/Not allowed/);
		}
		expect(() => parseCertInput({ action: 'cert-use', id: 2, confirm: 'web', ui_port: 80 })).toThrow(/Not allowed/);
		expect(() => parseCertInput({ action: 'cert-use', id: -1, confirm: 'web' })).toThrow(/whole number/);
		expect(() => parseCertInput({ action: 'cert-delete', id: 2 })).toThrow(/Unknown/);
		expect(() => parseCertInput(null)).toThrow(/JSON object/);
	});
});

describe('certBlocked', () => {
	it('lets a good request through', () => {
		expect(certBlocked(issue(), ctx())).toBeNull();
		expect(certBlocked({ action: 'cert-use', id: 2, confirm: 'web' }, ctx())).toBeNull();
	});
	it('refuses a bad issue request', () => {
		expect(certBlocked(issue({ name: 'web' }), ctx())).toMatch(/already a certificate named web/);
		expect(certBlocked(issue({ name: 'x' }), ctx({ certificates: [cert({ id: 9, name: 'x-request', kind: 'csr' })] }))).toMatch(/x-request/);
		expect(certBlocked(issue({ domains: ['10.2.110.23'] }), ctx())).toMatch(/IP address/);
		expect(certBlocked(issue({ domains: [] }), ctx())).toMatch(/at least one/);
		expect(certBlocked(issue({ authenticator: 99 }), ctx())).toMatch(/authenticator no longer exists/);
		expect(certBlocked(issue({ directory: 'https://evil.example/directory' }), ctx())).toMatch(/does not offer/);
	});
	it('refuses to use a certificate that is gone, a name not typed, one that cannot work, or when Remora cannot change its pin', () => {
		expect(certBlocked({ action: 'cert-use', id: 42, confirm: 'x' }, ctx())).toMatch(/no longer there/);
		expect(certBlocked({ action: 'cert-use', id: 2, confirm: 'nope' }, ctx())).toMatch(/Type the certificate's name, web/);
		expect(certBlocked({ action: 'cert-use', id: 1, confirm: 'truenas_default' }, ctx())).toMatch(/already uses/);
		expect(certBlocked({ action: 'cert-use', id: 2, confirm: 'web' }, ctx({ choices: choices({ canSwitch: false, cannotSwitchWhy: 'deployment' }) }))).toBe('deployment');
		expect(certBlocked({ action: 'cert-use', id: 2, confirm: 'web' }, ctx({ choices: choices({ host: 'file02.ad.doman.dk' }) }))).toMatch(/not made for file02/);
		expect(certBlocked({ action: 'cert-use', id: 2, confirm: 'web' }, ctx({ choices: choices({ host: '10.2.110.23', hostIsName: false }) }))).toMatch(/IP address/);
	});
});

describe('the allowlists', () => {
	it('lists only the shapes Remora builds and nothing wider', () => {
		for (const m of ['certificate.create', 'certificate.delete', 'system.general.update', 'system.general.checkin']) expect(isWriteMethod(m)).toBe(true);
		for (const m of ['certificate.update', 'acme.dns.authenticator.create', 'acme.dns.authenticator.update', 'acme.dns.authenticator.delete', 'system.general.ui_restart', 'kmip.update', 'system.reboot']) expect(isWriteMethod(m)).toBe(false);
		for (const m of ['certificate.create', 'certificate.delete', 'system.general.update', 'system.general.checkin']) expect(isReadMethod(m)).toBe(false);
		expect(isReadMethod('acme.dns.authenticator.query')).toBe(true);
		expect(isReadMethod('certificate.acme_server_choices')).toBe(true);
	});
});

describe('waitForJob', () => {
	it('polls until the job ends and returns its result', async () => {
		let n = 0;
		const client = { call: async () => (++n < 3 ? [{ id: 5, state: 'RUNNING' }] : [{ id: 5, state: 'SUCCESS', result: { id: 9 } }]) } as never;
		let t = 0;
		const out = await waitForJob(client, 5, 60_000, async (ms) => void (t += ms), () => t);
		expect(out).toEqual({ state: 'SUCCESS', error: null, result: { id: 9 } });
		expect(n).toBe(3);
	});
	it('gives up after the time', async () => {
		let t = 0;
		await expect(waitForJob({ call: async () => [{ id: 5, state: 'RUNNING' }] } as never, 5, 5000, async (ms) => void (t += ms), () => t)).rejects.toThrow(/still working/);
	});
	it('returns a failed job\'s error', async () => {
		const out = await waitForJob({ call: async () => [{ id: 5, state: 'FAILED', error: 'DNS problem' }] } as never, 5, 5000);
		expect(out).toMatchObject({ state: 'FAILED', error: 'DNS problem' });
	});
});

describe('certificate writes against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: Array<Record<string, unknown>>;
	let outcomes: Map<number, JobOutcome>;
	let nextJob: number;
	const sent = () => server.calls.filter((c) => c.method !== 'auth.login_with_api_key');
	const waiter = async (id: number): Promise<JobOutcome> => outcomes.get(id) ?? { state: 'SUCCESS', error: null, result: null };

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		outcomes = new Map();
		nextJob = 100;
		server.handlers.set('certificate.create', ([p]) => {
			const id = nextJob++;
			const body = p as { create_type: string };
			outcomes.set(id, body.create_type === 'CERTIFICATE_CREATE_CSR' ? { state: 'SUCCESS', error: null, result: { id: 11 } } : { state: 'SUCCESS', error: null, result: { id: 12 } });
			return id;
		});
		server.handlers.set('certificate.delete', () => {
			const id = nextJob++;
			outcomes.set(id, { state: 'SUCCESS', error: null, result: true });
			return id;
		});
		server.handlers.set('system.general.update', () => ({}));
		server.handlers.set('system.general.checkin', () => ({}));
		conn = new TrueNASConnection({ url: server.url, apiKey: 'write-key', allowInsecureTransport: true, isMethodAllowed: isWriteMethod, allowlistName: 'write', logger: quiet });
		conn.start();
		await conn.waitUntilReady(2000);
		writer = new Writer({ client: conn, authConfigured: true });
		audit = [];
		setAuditSink((l) => audit.push(JSON.parse(l.slice(8))));
	});

	afterEach(async () => {
		await conn.stop();
		await server.close();
		setAuditSink((l) => console.log(l));
	});

	it('makes a signing request and then the ACME certificate from it, with exactly the fields it names', async () => {
		const made = await runIssue(writer, actor, issue({ domains: ['file03.ad.doman.dk', 'nas.doman.dk'] }), waiter);
		expect(made).toEqual({ id: 12, name: 'fresh' });
		const creates = server.calls.filter((c) => c.method === 'certificate.create');
		expect(creates.map((c) => c.params)).toEqual([
			[{ create_type: 'CERTIFICATE_CREATE_CSR', name: 'fresh-request', common: 'file03.ad.doman.dk', san: ['file03.ad.doman.dk', 'nas.doman.dk'], key_type: 'RSA', key_length: 2048, digest_algorithm: 'SHA256' }],
			[{ create_type: 'CERTIFICATE_CREATE_ACME', name: 'fresh', csr_id: 11, tos: true, acme_directory_uri: PROD, dns_mapping: { 'DNS:file03.ad.doman.dk': 7, 'DNS:nas.doman.dk': 7 } }]
		]);
		expect(server.calls.some((c) => c.method === 'certificate.delete')).toBe(false);
		const targets = audit.filter((a) => a.outcome === 'requested').map((a) => a.target);
		expect(targets[0]).toContain('signing request fresh-request for file03.ad.doman.dk, nas.doman.dk (RSA 2048)');
		expect(targets[1]).toContain('certificate fresh for file03.ad.doman.dk, nas.doman.dk');
		expect(JSON.stringify(audit)).not.toMatch(/privatekey|BEGIN/);
	});

	it('names the test directory in the audit so nobody takes the certificate for a real one', async () => {
		await runIssue(writer, actor, issue({ directory: STAGING }), waiter);
		expect(audit.filter((a) => a.outcome === 'requested').at(-1)!.target).toContain('test directory');
	});

	it('deletes the signing request it just made when the ACME step fails, and says what went wrong', async () => {
		server.handlers.set('certificate.create', ([p]) => {
			const id = nextJob++;
			const body = p as { create_type: string };
			outcomes.set(id, body.create_type === 'CERTIFICATE_CREATE_CSR' ? { state: 'SUCCESS', error: null, result: { id: 11 } } : { state: 'FAILED', error: 'DNS problem: NXDOMAIN looking up TXT for _acme-challenge', result: null });
			return id;
		});
		await expect(runIssue(writer, actor, issue(), waiter)).rejects.toThrow(/NXDOMAIN/);
		const del = server.calls.filter((c) => c.method === 'certificate.delete');
		expect(del.map((c) => c.params)).toEqual([[11, false]]);
		expect(audit.some((a) => a.method === 'certificate.delete' && String(a.target).includes('fresh-request'))).toBe(true);
	});

	it('tells the person to delete the request when even that cannot be done', async () => {
		server.handlers.set('certificate.create', ([p]) => {
			const id = nextJob++;
			outcomes.set(id, (p as { create_type: string }).create_type === 'CERTIFICATE_CREATE_CSR' ? { state: 'SUCCESS', error: null, result: { id: 11 } } : { state: 'FAILED', error: 'no good', result: null });
			return id;
		});
		server.handlers.set('certificate.delete', () => {
			throw new Error('in use');
		});
		await expect(runIssue(writer, actor, issue(), waiter)).rejects.toThrow(/no good.*fresh-request is still in TrueNAS/);
	});

	it('stops at a failed signing request without going on to ACME', async () => {
		server.handlers.set('certificate.create', () => {
			const id = nextJob++;
			outcomes.set(id, { state: 'FAILED', error: 'country is required', result: null });
			return id;
		});
		await expect(runIssue(writer, actor, issue(), waiter)).rejects.toThrow(/country is required/);
		expect(server.calls.filter((c) => c.method === 'certificate.create')).toHaveLength(1);
		expect(server.calls.some((c) => c.method === 'certificate.delete')).toBe(false);
	});

	// ---- use ----
	const timing: UseTiming = { rollbackSeconds: 120, presentMs: 30_000, reconnectMs: 10_000, pollMs: 1000 };
	function env(over: Partial<UseEnv> = {}): UseEnv & { pins: string[]; clock: { t: number } } {
		const clock = { t: 0 };
		const pins: string[] = [];
		return {
			pins,
			clock,
			currentPin: SHA256.replace(/00/g, '77'),
			readLive: async () => ({ sha1: SHA1, sha256: SHA256 }),
			setPin: async (f) => void pins.push(f),
			writerReady: async () => writer,
			sleep: async (ms) => void (clock.t += ms),
			now: () => clock.t,
			...over
		};
	}

	it('switches the interface with only the certificate and the safety timer, sets no pin for Let\'s Encrypt, then confirms', async () => {
		const e = env();
		const result = await runUse(writer, actor, cert(), e, timing);
		expect(result).toEqual({ pin: '', trust: 'chain' });
		expect(e.pins).toEqual(['']);
		expect(sent().map((c) => c.method)).toEqual(['system.general.update', 'system.general.checkin']);
		expect(sent()[0]!.params).toEqual([{ ui_certificate: 2, ui_restart_delay: 5, rollback_timeout: 120 }]);
		expect(audit.map((a) => a.outcome)).toEqual(['requested', 'ok', 'requested', 'ok']);
	});

	it('pins the fingerprint it saw for any other certificate', async () => {
		const e = env();
		const result = await runUse(writer, actor, cert({ acmeUri: null }), e, timing);
		expect(result).toEqual({ pin: SHA256, trust: 'pin' });
		expect(e.pins).toEqual([SHA256]);
	});

	it('waits for the interface to restart (it answers wrongly or not at all first)', async () => {
		let n = 0;
		const e = env({
			readLive: async () => {
				if (++n === 1) throw new Error('connection refused');
				if (n === 2) return { sha1: '00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33', sha256: SHA256 };
				return { sha1: SHA1, sha256: SHA256 };
			}
		});
		await runUse(writer, actor, cert(), e, timing);
		expect(n).toBe(3);
	});

	it('changes nothing in Remora when the interface never presents the certificate', async () => {
		const e = env({ readLive: async () => ({ sha1: '00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33', sha256: SHA256 }) });
		await expect(runUse(writer, actor, cert(), e, timing)).rejects.toThrow(/did not present web in time.*Nothing was changed in Remora.*returns to the old certificate/);
		expect(e.pins).toEqual([]);
		expect(sent().map((c) => c.method)).toEqual(['system.general.update']);
	});

	it('puts the old pin back when Remora cannot reconnect, and never confirms', async () => {
		const e = env({
			writerReady: async () => {
				throw new Error('the write connection did not come back');
			}
		});
		const old = e.currentPin;
		await expect(runUse(writer, actor, cert(), e, timing)).rejects.toThrow(/could not connect with the new certificate.*went back to the old certificate setting.*returns to the old certificate/);
		expect(e.pins).toEqual(['', old]);
		expect(server.calls.some((c) => c.method === 'system.general.checkin')).toBe(false);
	});

	it('puts the old pin back when the confirmation is refused', async () => {
		server.handlers.set('system.general.checkin', () => {
			throw new Error('nothing to confirm');
		});
		const e = env();
		const old = e.currentPin;
		await expect(runUse(writer, actor, cert(), e, timing)).rejects.toThrow(/did not take the confirmation/);
		expect(e.pins).toEqual(['', old]);
	});

	it('says so when the old pin cannot be put back either', async () => {
		let n = 0;
		const e = env({
			writerReady: async () => {
				throw new Error('gone');
			},
			setPin: async () => {
				if (++n > 1) throw new Error('disk full');
			}
		});
		await expect(runUse(writer, actor, cert(), e, timing)).rejects.toThrow(/could not put the old certificate setting back/);
	});

	it('does not touch the pin when it already is what it should be', async () => {
		const e = env({ currentPin: '' });
		await runUse(writer, actor, cert(), e, timing);
		expect(e.pins).toEqual([]);
	});
});
