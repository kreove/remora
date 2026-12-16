import { describe, expect, it } from 'vitest';
import { addressPoolProblem, addressPoolsProblem, cidrV6Problem, dockerChanged, imageRefProblem, mirrorProblem, mirrorsProblem, parseNetwork, registryNameProblem, registryUriProblem, type DockerSettings } from './apps-settings.ts';

const cur: DockerSettings = {
	pool: 'tank', dataset: 'tank/ix-apps', enableImageUpdates: true,
	addressPools: [{ base: '172.17.0.0/12', size: 24 }, { base: 'fdd0::/48', size: 64 }],
	cidrV6: 'fdd0::/64', registryMirrors: []
};

describe('networks and address pools', () => {
	it('reads both families', () => {
		expect(parseNetwork('172.17.0.0/12')).toEqual({ family: 4, address: '172.17.0.0', prefix: 12 });
		expect(parseNetwork('fdd0::/48')).toMatchObject({ family: 6, prefix: 48 });
		expect(parseNetwork('172.17.0.0')).toMatch(/must be written like/);
		expect(parseNetwork('300.1.1.1/8')).toMatch(/not an IP address/);
		expect(parseNetwork('10.0.0.0/33')).toMatch(/at most 32/);
	});
	it('checks a pool: the size is not smaller than the prefix and fits the family', () => {
		expect(addressPoolProblem({ base: '172.17.0.0/12', size: 24 })).toBeNull();
		expect(addressPoolProblem({ base: 'fdd0::/48', size: 64 })).toBeNull();
		expect(addressPoolProblem({ base: '172.17.0.0/12', size: 8 })).toMatch(/from 12 to 32/);
		expect(addressPoolProblem({ base: '172.17.0.0/12', size: 33 })).toMatch(/from 12 to 32/);
		expect(addressPoolProblem({ base: '0.0.0.0/0', size: 24 })).toMatch(/every address/);
		expect(addressPoolProblem({ base: '10.0.0.0/8', size: 24.5 })).toMatch(/whole number/);
	});
	it('refuses a repeat and too many', () => {
		expect(addressPoolsProblem([{ base: '10.0.0.0/8', size: 24 }, { base: '10.0.0.0/8', size: 24 }])).toMatch(/twice/);
		expect(addressPoolsProblem(Array.from({ length: 21 }, (_, i) => ({ base: `10.${i}.0.0/16`, size: 24 })))).toMatch(/At most 20/);
		expect(addressPoolsProblem([])).toBeNull();
	});
	it('wants an IPv6 network for the v6 setting', () => {
		expect(cidrV6Problem('fdd0::/64')).toBeNull();
		expect(cidrV6Problem('10.0.0.0/8')).toMatch(/not an IPv6/);
		expect(cidrV6Problem('nonsense')).toMatch(/must be written/);
	});
});

describe('registry mirrors', () => {
	it('takes https, and http only when marked insecure', () => {
		expect(mirrorProblem({ url: 'https://mirror.example.com', insecure: false })).toBeNull();
		expect(mirrorProblem({ url: 'http://mirror.lan:5000', insecure: true })).toBeNull();
		expect(mirrorProblem({ url: 'http://mirror.lan:5000', insecure: false })).toMatch(/not encrypted/);
		expect(mirrorProblem({ url: 'https://mirror.example.com', insecure: true })).toMatch(/untick/);
		expect(mirrorProblem({ url: 'ftp://x', insecure: false })).toMatch(/https or http/);
		expect(mirrorProblem({ url: 'https://u:p@mirror.example.com', insecure: false })).toMatch(/no login/);
		expect(mirrorProblem({ url: 'mirror', insecure: false })).toMatch(/not a web address/);
	});
	it('refuses a repeat (a trailing slash is the same address)', () => {
		expect(mirrorsProblem([{ url: 'https://a.example/', insecure: false }, { url: 'https://A.example', insecure: false }])).toMatch(/twice/);
	});
});

describe('what changed', () => {
	const same = { enableImageUpdates: true, addressPools: cur.addressPools.map((p) => ({ ...p })), cidrV6: 'FDD0::/64', registryMirrors: [] };
	it('sees nothing in an identical form (case does not count)', () => expect(dockerChanged(cur, same)).toEqual([]));
	it('names each changed field', () => {
		expect(dockerChanged(cur, { ...same, enableImageUpdates: false })).toEqual(['image updates']);
		expect(dockerChanged(cur, { ...same, addressPools: [{ base: '172.17.0.0/12', size: 25 }, same.addressPools[1]!] })).toEqual(['address pools']);
		expect(dockerChanged(cur, { ...same, cidrV6: 'fdd1::/64' })).toEqual(['IPv6 network']);
		expect(dockerChanged(cur, { ...same, registryMirrors: [{ url: 'https://m', insecure: false }] })).toEqual(['registry mirrors']);
	});
});

describe('image references and registries', () => {
	it('accepts what docker pull takes', () => {
		for (const r of ['nginx', 'nginx:1.27', 'ghcr.io/owner/app:latest', 'localhost:5000/a/b:1', 'nginx@sha256:' + 'a'.repeat(64)]) expect(imageRefProblem(r), r).toBeNull();
	});
	it('refuses the rest', () => {
		for (const r of ['', 'two words', '-flag', '/abs', 'a//b', 'a:', 'a..b', 'a;rm', 'x'.repeat(301)]) expect(imageRefProblem(r), r).not.toBeNull();
	});
	it('wants an https registry address', () => {
		expect(registryUriProblem('')).toBeNull();
		expect(registryUriProblem('https://ghcr.io')).toBeNull();
		expect(registryUriProblem('http://ghcr.io')).toMatch(/https/);
		expect(registryUriProblem('https://u:p@ghcr.io')).toMatch(/no login/);
		expect(registryUriProblem('ghcr')).toMatch(/not a web address/);
	});
	it('names a registry once', () => {
		expect(registryNameProblem('ghcr', ['dockerhub'])).toBeNull();
		expect(registryNameProblem('  ', [])).toMatch(/name/);
		expect(registryNameProblem('GHCR', ['ghcr'])).toMatch(/already/);
	});
});
