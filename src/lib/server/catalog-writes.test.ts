import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultValues, type Values } from '../app-schema.ts';
import { schema } from '../app-schema.fixtures.ts';
import type { CatalogDetails } from '../catalog.ts';
import { setAuditSink } from './audit.ts';
import { hostPathProblem, installApp, installBlocked, nameProblem, parseInstallInput, planInstall, type InstallInput, type PathFacts } from './catalog-writes.ts';
import { toCatalogDetails, toCatalogEntries } from './catalog.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const details = (o: Partial<CatalogDetails> = {}): CatalogDetails => ({
	name: 'demo', train: 'community', title: 'Demo', description: 'A demo app', home: null, sources: [], categories: [], icon: null,
	version: '1.2.3', humanVersion: '2.0', appVersion: '2.0', healthy: true, healthyError: null, supported: true,
	risks: [], runAs: ['Container [demo] runs as non-root user.'], capabilities: [], schema, unsupported: null, ...o
});
const input = (o: Partial<InstallInput> = {}): InstallInput => {
	const values = defaultValues(schema);
	values.admin_password = 'longenough';
	return { train: 'community', app: 'demo', name: 'demo', values, acceptRisks: false, ...o };
};
const ctx = (facts: PathFacts[] = []) => ({ installed: ['rustfs'], pools: ['vault', 'minivault'], facts });
const hostValues = (path: string): Values => {
	const v = input().values;
	const data = (v.storage as { data: Values }).data;
	data.type = 'host_path';
	data.host_path_config = { acl_enable: false, path };
	return v;
};

describe('install input and names', () => {
	it('takes the documented fields only', () => {
		expect(parseInstallInput({ train: 'stable', app: 'plex', name: 'plex', values: {}, acceptRisks: false }).app).toBe('plex');
		expect(() => parseInstallInput({ train: 'stable', app: 'plex', name: 'plex', values: {}, acceptRisks: false, custom_app: true })).toThrow(/Not accepted here: custom_app/);
		expect(() => parseInstallInput({ train: 'x/../y', app: 'plex', name: 'p', values: {}, acceptRisks: false })).toThrow(/train/);
		expect(() => parseInstallInput({ train: 'stable', app: 'plex', name: 'p', values: [], acceptRisks: false })).toThrow(/values/);
	});
	it('checks the name', () => {
		expect(nameProblem('plex-2', ['rustfs'])).toBeNull();
		expect(nameProblem('Plex', [])).toMatch(/lowercase/);
		expect(nameProblem('-plex', [])).toMatch(/lowercase/);
		expect(nameProblem('plex-', [])).toMatch(/lowercase/);
		expect(nameProblem('rustfs', ['rustfs'])).toMatch(/already installed/);
	});
});

describe('host path rules', () => {
	const pools = ['vault', 'minivault'];
	it('accepts a folder inside a pool', () => {
		expect(hostPathProblem('/mnt/vault/apps/demo', pools)).toBeNull();
		expect(hostPathProblem('/mnt/minivault/x/', pools)).toBeNull();
	});
	it('refuses everything else', () => {
		expect(hostPathProblem('/mnt/vault', pools)).toMatch(/whole pool/);
		expect(hostPathProblem('/mnt', pools)).toMatch(/under \/mnt/);
		expect(hostPathProblem('/etc/passwd', pools)).toMatch(/under \/mnt/);
		expect(hostPathProblem('/mnt/other/x', pools)).toMatch(/not one of this system's pools/);
		expect(hostPathProblem('/mnt/vault/../etc', pools)).toMatch(/plain path/);
		expect(hostPathProblem('/mnt/vault//x', pools)).toMatch(/plain path/);
		expect(hostPathProblem('/mnt/vault/.system/x', pools)).toMatch(/system folder/);
		expect(hostPathProblem('/mnt/vault/ix-applications/x', pools)).toMatch(/system folder/);
		expect(hostPathProblem('/mnt/vault/a\u0000b', pools)).toMatch(/not allowed/);
	});
});

describe('planning an install', () => {
	it('passes the sample with its defaults and a password', () => {
		const plan = planInstall(details(), input(), ctx());
		expect(plan.problems).toEqual([]);
		expect(installBlocked(plan, input())).toBeNull();
		expect(plan.secretNames).toEqual(['admin_password']);
	});
	it('needs an existing folder, which it shows with its dataset', () => {
		const i = input({ values: hostValues('/mnt/vault/apps/demo') });
		expect(planInstall(details(), i, ctx()).problems.map((p) => p.message).join(' ')).toMatch(/does not exist/);
		const ok = planInstall(details(), i, ctx([{ path: '/mnt/vault/apps/demo', exists: true, isDirectory: true, dataset: 'vault/apps' }]));
		expect(ok.problems).toEqual([]);
		expect(ok.paths).toEqual([{ where: 'Storage › Data › Host path › Path', path: '/mnt/vault/apps/demo', dataset: 'vault/apps' }]);
		const file = planInstall(details(), i, ctx([{ path: '/mnt/vault/apps/demo', exists: true, isDirectory: false, dataset: 'vault/apps' }]));
		expect(file.problems.map((p) => p.message).join(' ')).toMatch(/not a folder/);
	});
	it('refuses a pool root, a system folder and ACL changes', () => {
		expect(planInstall(details(), input({ values: hostValues('/mnt/vault') }), ctx()).problems[0]?.message).toMatch(/whole pool/);
		const v = hostValues('/mnt/vault/apps/demo');
		((v.storage as { data: Values }).data.host_path_config as Values).acl_enable = true;
		expect(planInstall(details(), input({ values: v }), ctx()).problems.map((p) => p.message).join(' ')).toMatch(/access control/);
	});
	it('refuses a name in use, an unsupported or unhealthy app', () => {
		expect(planInstall(details(), input({ name: 'rustfs' }), ctx()).problems[0]?.message).toMatch(/already installed/);
		expect(planInstall(details({ unsupported: 'x is a "cron" field' }), input(), ctx()).problems[0]?.message).toMatch(/can't be installed from here/);
		expect(planInstall(details({ supported: false }), input(), ctx()).problems[0]?.message).toMatch(/not supported/);
		expect(planInstall(details({ healthy: false, healthyError: 'broken' }), input(), ctx()).problems[0]?.message).toMatch(/unhealthy.*broken/);
	});
	it('asks for the tick when the catalog lists risks or the app runs as root', () => {
		const risky = details({ risks: ['Host Networking'] });
		const plan = planInstall(risky, input(), ctx());
		expect(installBlocked(plan, input())).toMatch(/Host Networking/);
		expect(installBlocked(plan, input({ acceptRisks: true }))).toBeNull();
		const root = planInstall(details({ runAs: ['Container [demo] runs as root user and group.'] }), input(), ctx());
		expect(root.acceptanceNeeded).toBe(true);
	});
});

describe('shaping the catalog', () => {
	it('lists entries sorted by title and drops broken ones', () => {
		const entries = toCatalogEntries([
			{ name: 'b', train: 'stable', title: 'Beta', latest_version: '1', icon_url: 'https://x/i.png' },
			{ name: 'a', train: 'community', title: 'Alpha', latest_version: '2', icon_url: 'javascript:1' },
			{ name: 'broken', train: 'stable' }
		]);
		expect(entries.map((e) => e.title)).toEqual(['Alpha', 'Beta']);
		expect(entries[0]?.icon).toBeNull();
	});
	it('reads the newest version\'s schema, risks and who it runs as', () => {
		const d = toCatalogDetails(
			{ name: 'plex', title: 'Plex', latest_version: '1.0', risks: [{ key: 'host_network', label: 'Host Networking' }], run_as_context: [{ description: 'Container [plex] runs as root user and group.' }], versions: { '1.0': { supported: true, schema } } },
			'stable'
		);
		expect(d.risks).toEqual(['Host Networking']);
		expect(d.runAs[0]).toMatch(/runs as root/);
		expect(d.unsupported).toBeNull();
		expect(toCatalogDetails({ name: 'x' }, 'stable').unsupported).toMatch(/no version/);
	});
});

describe('the install call against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];
	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('app.create', () => 77);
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

	it('sends the catalog app, train, exact version and the shown values, and keeps the password out of the audit log', async () => {
		const i = input({ name: 'demo-1' });
		const plan = planInstall(details(), i, ctx());
		const run = await installApp(writer, { id: 'o', name: 'Kim' }, details(), i, plan);
		expect(run.jobId).toBe(77);
		const call = server.calls.at(-1)!;
		expect(call.method).toBe('app.create');
		const body = (call.params as [Record<string, unknown>])[0]!;
		expect(Object.keys(body).sort()).toEqual(['app_name', 'catalog_app', 'train', 'values', 'version']);
		expect(body).toMatchObject({ app_name: 'demo-1', catalog_app: 'demo', train: 'community', version: '1.2.3' });
		expect((body.values as Values).admin_password).toBe('longenough');
		expect(audit.join('\n')).not.toContain('longenough');
		expect(audit.at(-1)).toContain('secret fields set: admin_password');
	});

	it('knows the new methods: the write list has app.create, the read list the catalog calls', () => {
		expect(isWriteMethod('app.create')).toBe(true);
		expect(isReadMethod('app.create')).toBe(false);
		expect(isReadMethod('app.available')).toBe(true);
		expect(isReadMethod('catalog.get_app_details')).toBe(true);
	});
});
