import { describe, expect, it } from 'vitest';
import { toAppsSettings, toDockerSettings, toImages, toRegistries } from './apps-settings.ts';
import { appRegistriesQuery, appImagesQuery, REGISTRY_FIELDS, IMAGE_FIELDS } from './queries.ts';

describe('shaping', () => {
	it('reads the docker config defensively', () => {
		expect(toDockerSettings(null)).toBeNull();
		expect(toDockerSettings({ id: 1, pool: 'tank', dataset: 'tank/ix-apps', enable_image_updates: true, address_pools: [{ base: '172.17.0.0/12', size: 24 }, { base: 5 }], cidr_v6: 'fdd0::/64', registry_mirrors: [{ url: 'https://m', insecure: false }, {}] })).toEqual({
			pool: 'tank', dataset: 'tank/ix-apps', enableImageUpdates: true, addressPools: [{ base: '172.17.0.0/12', size: 24 }], cidrV6: 'fdd0::/64', registryMirrors: [{ url: 'https://m', insecure: false }]
		});
		expect(toDockerSettings({ id: 1, pool: null, dataset: null })?.pool).toBeNull();
	});
	it('lists images by tag, untagged last, and keeps no digests', () => {
		const out = toImages([
			{ id: 'sha256:b', repo_tags: [], size: 5, created: '2026-01-02T00:00:00Z', dangling: true, repo_digests: ['x@sha256:1'] },
			{ id: 'sha256:a', repo_tags: ['nginx:1'], size: 10, created: 'nonsense', update_available: true },
			{ repo_tags: ['no-id'] }
		]);
		expect(out.map((i) => i.id)).toEqual(['sha256:a', 'sha256:b']);
		expect(out[0]).toEqual({ id: 'sha256:a', tags: ['nginx:1'], size: 10, created: null, dangling: false, updateAvailable: true });
		expect(JSON.stringify(out)).not.toContain('sha256:1');
	});
	it('never lets a registry password through, even if TrueNAS sends one', () => {
		const out = toRegistries([{ id: 2, name: 'ghcr', uri: 'https://ghcr.io', username: 'me', password: 'hunter2hunter2', description: 'x' }]);
		expect(JSON.stringify(out)).not.toContain('hunter2');
		expect(out).toEqual([{ id: 2, name: 'ghcr', description: 'x', uri: 'https://ghcr.io', username: 'me' }]);
	});
	it('asks only for the safe fields', () => {
		expect(REGISTRY_FIELDS).not.toContain('password');
		expect(appRegistriesQuery()[1]).toMatchObject({ select: [...REGISTRY_FIELDS] });
		expect(IMAGE_FIELDS).not.toContain('repo_digests');
		expect(appImagesQuery()[1]).toMatchObject({ select: [...IMAGE_FIELDS] });
	});
	it('hides the registries from people who are not admins', () => {
		const facts = { status: { status: 'RUNNING', description: 'ok' }, config: { pool: 'tank' }, space: 5, catalog: { preferred_trains: ['stable'], location: 'x' }, trains: ['stable', 'community'], images: [], registries: [{ id: 1, name: 'a' }], pools: ['tank'], apps: [], problems: [], now: 1 };
		expect(toAppsSettings({ ...facts, admin: false }).registries).toBeNull();
		expect(toAppsSettings({ ...facts, admin: true }).registries).toHaveLength(1);
	});
});
