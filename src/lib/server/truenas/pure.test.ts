import { describe, expect, it } from 'vitest';
import { backoffDelay } from './backoff.ts';
import { apiUrl, ConfigError, normalizeFingerprint, normalizeHost, parseConfig } from './config.ts';
import { checkPin, compareVersions, parseReleaseVersion, toApiVersion } from './version.ts';
import { parseApiVersions } from './apiversions.ts';

describe('backoffDelay', () => {
	it('grows exponentially and stays within [exp/2, exp]', () => {
		expect(backoffDelay(0, { initialMs: 1000 }, () => 0)).toBe(500);
		expect(backoffDelay(0, { initialMs: 1000 }, () => 1)).toBe(1000);
		expect(backoffDelay(3, { initialMs: 1000 }, () => 1)).toBe(8000);
	});
	it('is capped at maxMs', () => {
		expect(backoffDelay(50, { initialMs: 1000, maxMs: 30_000 }, () => 1)).toBe(30_000);
	});
});

describe('version helpers', () => {
	it('parses system.info versions in old and new formats', () => {
		expect(parseReleaseVersion('25.10.5')).toBe('25.10.5');
		expect(parseReleaseVersion('TrueNAS-25.04.2')).toBe('25.04.2');
		expect(parseReleaseVersion('TrueNAS-SCALE-24.10.2.1')).toBe('24.10.2.1');
		expect(parseReleaseVersion('garbage')).toBeNull();
	});
	it('builds versioned API names', () => {
		expect(toApiVersion('TrueNAS-25.10.5')).toBe('v25.10.5');
		expect(toApiVersion('v26.0')).toBe('v26.0');
		expect(apiUrl('file03', 'v25.10.5')).toBe('wss://file03/api/v25.10.5');
	});
	it('compares versions numerically', () => {
		expect(compareVersions('25.10.10', '25.10.9')).toBe(1);
		expect(compareVersions('v25.10', '25.10.0')).toBe(0);
		expect(compareVersions('25.04.2', '25.10.0')).toBe(-1);
	});
	it('only warns when the box serves a newer API version than the pinned one', () => {
		expect(checkPin('v25.10.5', 'v25.10.5').status).toBe('match');
		expect(checkPin('v26.0', 'v25.10.5').status).toBe('newer-available');
		expect(checkPin('v25.04.2', 'v25.10.5').status).toBe('pinned-ahead');
	});
});

describe('config', () => {
	const fp = 'ab'.repeat(32);
	it('normalizes fingerprints from common formats', () => {
		const expected = Array(32).fill('AB').join(':');
		expect(normalizeFingerprint(fp)).toBe(expected);
		expect(normalizeFingerprint(`sha256:${expected.toLowerCase()}`)).toBe(expected);
		expect(() => normalizeFingerprint('abc')).toThrow(ConfigError);
	});
	it('refuses plain-text schemes for the host', () => {
		expect(() => normalizeHost('http://file03')).toThrow(/revokes API keys/);
		expect(() => normalizeHost('ws://file03')).toThrow(ConfigError);
		expect(normalizeHost('https://file03/ui/')).toBe('file03');
		expect(normalizeHost('file03:8443')).toBe('file03:8443');
	});
	it('requires host and key', () => {
		expect(() => parseConfig({})).toThrow(/TRUENAS_HOST/);
		expect(() => parseConfig({ TRUENAS_HOST: 'file03' })).toThrow(/TRUENAS_API_KEY/);
		const cfg = parseConfig({ TRUENAS_HOST: 'file03', TRUENAS_API_KEY: ' k ', TRUENAS_TLS_FINGERPRINT: fp });
		expect(cfg.apiKey).toBe('k');
		expect(cfg.tls.fingerprint256).toMatch(/^AB:AB/);
	});
});

describe('parseApiVersions', () => {
	it('reads the version picker of the /api/docs page', () => {
		// Trimmed from the docs index of a 25.10.8 box, whose newest API version is v25.10.5.
		const html =
			'<a class="navbar-brand py-1" href="#">TrueNAS API v25.10.5 (current)</a>' +
			'<select class="form-control"><option value="v25.10.5" selected>v25.10.5 (current)</option>' +
			'<option value="v25.10.4" >v25.10.4</option><option value="v24.10" >v24.10</option></select>';
		expect(parseApiVersions(html)).toEqual({ current: 'v25.10.5', available: ['v25.10.5', 'v25.10.4', 'v24.10'] });
		expect(parseApiVersions('<html>nothing here</html>')).toBeNull();
	});
});
