import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppsSettingsResponse } from '../apps-settings.ts';
import { setAuditSink } from './audit.ts';
import { appsBlocked, parseAppsInput, runApps, type AppsInput, type AppsState } from './apps-settings-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';

const state = (o: Partial<AppsState> = {}): AppsState => ({
	status: { state: 'RUNNING', description: 'ok' },
	settings: { pool: 'tank', dataset: 'tank/ix-apps', enableImageUpdates: true, addressPools: [{ base: '172.17.0.0/12', size: 24 }], cidrV6: 'fdd0::/64', registryMirrors: [] },
	catalog: { trains: ['stable', 'community', 'dev'], preferred: ['stable', 'community'], location: '/mnt/.ix-apps/truenas_catalog' },
	images: [{ id: 'sha256:aaa', tags: ['nginx:1.27'], size: 1, created: null, dangling: false, updateAvailable: false }],
	registries: [{ id: 3, name: 'ghcr', description: '', uri: 'https://ghcr.io', username: 'me' }],
	pools: ['tank', 'vault'], apps: ['plex', 'rustfs'], problems: [], ...o
} as AppsSettingsResponse);
const settings = (o: Partial<AppsInput> = {}): AppsInput => ({ action: 'docker-settings', enableImageUpdates: true, addressPools: [{ base: '172.17.0.0/12', size: 24 }], cidrV6: 'fdd0::/64', registryMirrors: [], acceptRestart: false, ...o }) as AppsInput;

describe('input', () => {
	it('takes each action’s own keys only', () => {
		expect(() => parseAppsInput({ action: 'docker-pool', pool: 'tank', migrate: true, confirm: '', acceptStop: false, force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseAppsInput({ action: 'image-delete', id: 'x', confirm: 'x', force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseAppsInput({ action: 'image-pull', image: 'a', auth_config: {} })).toThrow(/Not accepted here: auth_config/);
		expect(() => parseAppsInput({ action: 'docker-backup' })).toThrow(/Unknown apps action/);
		expect(() => parseAppsInput({ action: 'docker-pool', pool: 5 })).toThrow(/pool/);
		expect(parseAppsInput({ action: 'docker-pool', pool: null, confirm: 'tank', acceptStop: true })).toMatchObject({ pool: null });
	});
});

describe('what stops a change', () => {
	it('docker settings: needs a change, valid values, and the tick for a restart', () => {
		expect(appsBlocked(settings(), state())).toBe('Nothing to change.');
		expect(appsBlocked(settings({ enableImageUpdates: false }), state())).toBeNull();
		expect(appsBlocked(settings({ addressPools: [{ base: '10.0.0.0/8', size: 24 }] }), state())).toMatch(/Tick the box.*restarts Docker.*2 apps/);
		expect(appsBlocked(settings({ addressPools: [{ base: '10.0.0.0/8', size: 24 }], acceptRestart: true }), state())).toBeNull();
		expect(appsBlocked(settings({ addressPools: [{ base: '10.0.0.0/8', size: 4 }], acceptRestart: true }), state())).toMatch(/from 8 to 32/);
		expect(appsBlocked(settings({ cidrV6: '' }), state())).toMatch(/can not be empty/);
		expect(appsBlocked(settings({ registryMirrors: [{ url: 'http://x', insecure: false }] }), state())).toMatch(/not encrypted/);
		expect(appsBlocked(settings({ enableImageUpdates: false }), state({ settings: null }))).toMatch(/could not be read/);
		expect(appsBlocked(settings({ enableImageUpdates: false }), state({ status: { state: 'MIGRATING', description: '' } }))).toMatch(/migrating/);
	});
	it('a stopped Docker needs no tick for a restart', () => {
		expect(appsBlocked(settings({ addressPools: [{ base: '10.0.0.0/8', size: 24 }] }), state({ status: { state: 'STOPPED', description: '' } }))).toBeNull();
	});
	it('apps pool: a real other pool, the current one typed, and the apps accounted for', () => {
		const pick = (o: Partial<Extract<AppsInput, { action: 'docker-pool' }>>): AppsInput => ({ action: 'docker-pool', pool: 'vault', migrate: true, confirm: 'tank', acceptStop: false, ...o });
		expect(appsBlocked(pick({}), state())).toBeNull();
		expect(appsBlocked(pick({ pool: 'nope' }), state())).toMatch(/not a pool/);
		expect(appsBlocked(pick({ pool: 'tank' }), state())).toMatch(/already/);
		expect(appsBlocked(pick({ confirm: '' }), state())).toMatch(/Type the current apps pool/);
		expect(appsBlocked(pick({ migrate: false }), state())).toMatch(/Tick the box/);
		expect(appsBlocked(pick({ migrate: false, acceptStop: true }), state())).toBeNull();
		expect(appsBlocked(pick({ migrate: false }), state({ apps: [] }))).toBeNull();
		// first choice: nothing to confirm
		expect(appsBlocked(pick({ confirm: '' }), state({ settings: { ...state().settings!, pool: null } }))).toBeNull();
		expect(appsBlocked(pick({}), state({ status: { state: 'INITIALIZING', description: '' } }))).toMatch(/initializing/);
	});
	it('unsetting the pool needs the name and the apps’ stop acknowledged', () => {
		const unset = (o: Partial<Extract<AppsInput, { action: 'docker-pool' }>> = {}): AppsInput => ({ action: 'docker-pool', pool: null, migrate: false, confirm: 'tank', acceptStop: true, ...o });
		expect(appsBlocked(unset(), state())).toBeNull();
		expect(appsBlocked(unset({ confirm: 'x' }), state())).toMatch(/Type the pool's name/);
		expect(appsBlocked(unset({ acceptStop: false }), state())).toMatch(/Tick the box/);
		expect(appsBlocked(unset(), state({ settings: { ...state().settings!, pool: null } }))).toMatch(/No apps pool/);
	});
	it('trains: known, at least one, changed', () => {
		const t = (trains: string[]): AppsInput => ({ action: 'catalog-trains', trains });
		expect(appsBlocked(t(['stable', 'dev']), state())).toBeNull();
		expect(appsBlocked(t([]), state())).toMatch(/at least one/);
		expect(appsBlocked(t(['stable', 'x']), state())).toMatch(/no train called x/);
		expect(appsBlocked(t(['community', 'stable']), state())).toBe('Nothing to change.');
	});
	it('pull: Docker running, a valid reference, a login only as a pair', () => {
		const pull = (o: Partial<Extract<AppsInput, { action: 'image-pull' }>> = {}): AppsInput => ({ action: 'image-pull', image: 'nginx:1', registryUri: '', username: '', password: '', ...o });
		expect(appsBlocked(pull(), state())).toBeNull();
		expect(appsBlocked(pull({ image: 'a b' }), state())).toMatch(/no spaces/);
		expect(appsBlocked(pull({ username: 'me' }), state())).toMatch(/both/);
		expect(appsBlocked(pull({ registryUri: 'https://ghcr.io' }), state())).toMatch(/only used together/);
		expect(appsBlocked(pull({ registryUri: 'http://x', username: 'a', password: 'b' }), state())).toMatch(/https/);
		expect(appsBlocked(pull(), state({ status: { state: 'UNCONFIGURED', description: '' } }))).toMatch(/not running/);
	});
	it('image delete needs the image to exist and its name typed', () => {
		const del = (o: Partial<Extract<AppsInput, { action: 'image-delete' }>> = {}): AppsInput => ({ action: 'image-delete', id: 'sha256:aaa', confirm: 'nginx:1.27', ...o });
		expect(appsBlocked(del(), state())).toBeNull();
		expect(appsBlocked(del({ confirm: 'x' }), state())).toMatch(/Type the image's name/);
		expect(appsBlocked(del({ id: 'sha256:zzz' }), state())).toMatch(/gone/);
		expect(appsBlocked(del(), state({ images: null }))).toMatch(/could not be read/);
	});
	it('registries: unique names, a login on create, a typed name to delete', () => {
		const create = (o: Partial<Extract<AppsInput, { action: 'registry-create' }>> = {}): AppsInput => ({ action: 'registry-create', name: 'hub', description: '', uri: '', username: 'me', password: 'secret-token', ...o });
		expect(appsBlocked(create(), state())).toBeNull();
		expect(appsBlocked(create({ name: 'GHCR' }), state())).toMatch(/already/);
		expect(appsBlocked(create({ password: '' }), state())).toMatch(/password/);
		expect(appsBlocked(create({ uri: 'http://x' }), state())).toMatch(/https/);
		expect(appsBlocked({ action: 'registry-update', id: 3 }, state())).toBe('Nothing to change.');
		expect(appsBlocked({ action: 'registry-update', id: 3, password: 'new' }, state())).toBeNull();
		expect(appsBlocked({ action: 'registry-update', id: 9, password: 'new' }, state())).toMatch(/gone/);
		expect(appsBlocked({ action: 'registry-delete', id: 3, confirm: 'ghcr' }, state())).toBeNull();
		expect(appsBlocked({ action: 'registry-delete', id: 3, confirm: '' }, state())).toMatch(/Type the registry's name/);
	});
});

describe('against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];
	const last = () => server.calls.at(-1)!;

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		server.handlers.set('docker.update', () => 901);
		server.handlers.set('catalog.sync', () => 902);
		server.handlers.set('app.image.pull', () => 903);
		for (const m of ['catalog.update', 'app.image.delete', 'app.registry.create', 'app.registry.update', 'app.registry.delete']) server.handlers.set(m, () => null);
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
	const run = (input: AppsInput, s = state()) => runApps(writer, actor, input, s, 'file02');

	it('sends only the Docker fields that differ', async () => {
		const r = await run(settings({ enableImageUpdates: false }));
		expect(last()).toEqual({ method: 'docker.update', params: [{ enable_image_updates: false }] });
		expect(r.jobId).toBe(901);
		await run(settings({ addressPools: [{ base: '10.0.0.0/8', size: 24 }], registryMirrors: [{ url: 'https://m.example', insecure: false }], acceptRestart: true }));
		expect(last().params).toEqual([{ address_pools: [{ base: '10.0.0.0/8', size: 24 }], registry_mirrors: [{ url: 'https://m.example', insecure: false }] }]);
		expect(audit.at(-1)).toContain('change the Docker settings of file02: address pools, registry mirrors');
	});
	it('chooses a pool with no migrate flag the first time, and sends it when changing', async () => {
		await run({ action: 'docker-pool', pool: 'vault', migrate: true, confirm: '', acceptStop: false }, state({ settings: { ...state().settings!, pool: null } }));
		expect(last().params).toEqual([{ pool: 'vault' }]);
		await run({ action: 'docker-pool', pool: 'vault', migrate: false, confirm: 'tank', acceptStop: true });
		expect(last().params).toEqual([{ pool: 'vault', migrate_applications: false }]);
		expect(audit.at(-1)).toContain('from tank to vault, leaving the apps');
		await run({ action: 'docker-pool', pool: null, migrate: false, confirm: 'tank', acceptStop: true });
		expect(last().params).toEqual([{ pool: null }]);
	});
	it('trains, sync, pull and delete send what they should and never force', async () => {
		await run({ action: 'catalog-trains', trains: ['stable', 'stable', 'dev'] });
		expect(last()).toEqual({ method: 'catalog.update', params: [{ preferred_trains: ['stable', 'dev'] }] });
		await run({ action: 'catalog-sync' });
		expect(last()).toEqual({ method: 'catalog.sync', params: [] });
		await run({ action: 'image-pull', image: 'nginx:1', registryUri: '', username: '', password: '' });
		expect(last().params).toEqual([{ image: 'nginx:1' }]);
		await run({ action: 'image-delete', id: 'sha256:aaa', confirm: 'nginx:1.27' });
		expect(last()).toEqual({ method: 'app.image.delete', params: ['sha256:aaa', { force: false }] });
	});
	it('keeps a pull login and a registry password out of the audit log and errors', async () => {
		await run({ action: 'image-pull', image: 'ghcr.io/o/a:1', registryUri: 'https://ghcr.io', username: 'me', password: 'topsecret-token' });
		expect(last().params).toEqual([{ image: 'ghcr.io/o/a:1', auth_config: { username: 'me', password: 'topsecret-token' }, registry_uri: 'https://ghcr.io' }]);
		await run({ action: 'registry-create', name: 'hub', description: 'd', uri: 'https://index.docker.io/v1/', username: 'me', password: 'another-secret' });
		expect(last().params).toEqual([{ name: 'hub', username: 'me', password: 'another-secret', description: 'd', uri: 'https://index.docker.io/v1/' }]);
		await run({ action: 'registry-update', id: 3, password: 'third-secret', name: 'ghcr2' });
		expect(last().params).toEqual([3, { name: 'ghcr2', password: 'third-secret' }]);
		await run({ action: 'registry-delete', id: 3, confirm: 'ghcr' });
		expect(last()).toEqual({ method: 'app.registry.delete', params: [3] });
		const log = audit.join('\n');
		for (const s of ['topsecret-token', 'another-secret', 'third-secret']) expect(log).not.toContain(s);
		expect(log).toContain('create registry login hub');
	});
});

describe('allowlist', () => {
	it('reads on the read key; the changes on the write key only', () => {
		for (const m of ['docker.config', 'docker.status', 'app.available_space', 'app.image.query', 'app.registry.query', 'catalog.config', 'catalog.trains']) {
			expect(isReadMethod(m), m).toBe(true);
			expect(isWriteMethod(m), m).toBe(false);
		}
		for (const m of ['docker.update', 'catalog.update', 'catalog.sync', 'app.image.pull', 'app.image.delete', 'app.registry.create', 'app.registry.update', 'app.registry.delete']) {
			expect(isWriteMethod(m), m).toBe(true);
			expect(isReadMethod(m), m).toBe(false);
		}
	});
	it('leaves backups, restores and the rest of the docker family unlisted', () => {
		for (const m of ['docker.backup', 'docker.restore_backup', 'docker.delete_backup', 'docker.list_backups', 'docker.network.delete', 'app.image.prune', 'app.registry.create_custom', 'acme.dns.authenticator.create']) {
			expect(isWriteMethod(m), m).toBe(false);
			expect(isReadMethod(m), m).toBe(false);
		}
	});
});
