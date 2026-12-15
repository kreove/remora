import { describe, expect, it } from 'vitest';
import type { CertificateRow } from './network.ts';
import { certNameProblem, coversHost, domainProblem, domainsProblem, hostName, isStagingDirectory, normalizeFingerprint, parseDomains, suggestCertName, trustAfterSwitch, useProblem } from './cert-switch.ts';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const DAY = 86_400_000;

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
		fingerprint: 'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD',
		acmeUri: 'https://acme-v02.api.letsencrypt.org/directory',
		renewDays: 10,
		usedByUi: false,
		...over
	};
}

describe('names', () => {
	it('accepts plain DNS names and refuses wildcards, addresses and one-label names', () => {
		expect(domainProblem('file03.ad.doman.dk')).toBeNull();
		expect(domainProblem('*.doman.dk')).toMatch(/wildcard/);
		expect(domainProblem('10.2.110.23')).toMatch(/IP address/);
		expect(domainProblem('fd00::1')).toMatch(/IP address/);
		expect(domainProblem('file03')).toMatch(/full name/);
		expect(domainProblem('bad_name.example.com')).toMatch(/not a valid/);
		expect(domainProblem('-x.example.com')).toMatch(/not a valid/);
		expect(domainProblem('example.123')).toMatch(/not a valid/);
	});
	it('reads names separated by lines, commas or spaces, lower case, once each', () => {
		expect(parseDomains('File03.ad.doman.dk,\n nas.doman.dk  FILE03.ad.doman.dk. ')).toEqual(['file03.ad.doman.dk', 'nas.doman.dk']);
		expect(parseDomains('  ')).toEqual([]);
	});
	it('wants one to five valid names', () => {
		expect(domainsProblem([])).toMatch(/at least one/);
		expect(domainsProblem(['a.example.com', 'b.example.com', 'c.example.com', 'd.example.com', 'e.example.com', 'f.example.com'])).toMatch(/At most 5/);
		expect(domainsProblem(['a.example.com', 'nope'])).toMatch(/full name/);
		expect(domainsProblem(['a.example.com'])).toBeNull();
	});
	it('keeps a certificate name to what TrueNAS takes and unused', () => {
		expect(certNameProblem('', [])).toMatch(/name/);
		expect(certNameProblem('a b', [])).toMatch(/letters/);
		expect(certNameProblem('x'.repeat(61), [])).toMatch(/60/);
		expect(certNameProblem('web', ['web'])).toMatch(/already/);
		expect(certNameProblem('web-2026_1', ['web'])).toBeNull();
	});
	it('suggests a name from the host and the day, and avoids a taken one', () => {
		expect(suggestCertName('file03.ad.doman.dk', [], NOW)).toBe('remora-file03-ad-doman-dk-20261215');
		expect(suggestCertName('file03.ad.doman.dk', ['remora-file03-ad-doman-dk-20261215'], NOW)).toBe('remora-file03-ad-doman-dk-20261215-2');
		expect(certNameProblem(suggestCertName('a'.repeat(100) + '.example.com', [], NOW), [])).toBeNull();
	});
	it('takes the host out of a saved address', () => {
		expect(hostName('File03.ad.doman.dk')).toBe('file03.ad.doman.dk');
		expect(hostName('file03.ad.doman.dk:8443')).toBe('file03.ad.doman.dk');
		expect(hostName('[fd00::1]:8443')).toBe('fd00::1');
		expect(hostName('10.2.110.23')).toBe('10.2.110.23');
	});
});

describe('fingerprints', () => {
	it('compares whatever the spelling', () => {
		const a = '4F:31:EE:BA:4E:2B:1B:7E:CB:4D:78:EE:F0:71:88:1D:DC:7D:A0:3D';
		expect(normalizeFingerprint(a.toLowerCase().replaceAll(':', ''))).toBe(a);
		expect(normalizeFingerprint(a.replaceAll(':', ' '))).toBe(a);
		expect(normalizeFingerprint(null)).toBeNull();
		expect(normalizeFingerprint('4F:31')).toBeNull();
	});
});

describe('which host a certificate is for', () => {
	it('matches the common name and the alternative names, and a wildcard for one label', () => {
		expect(coversHost(cert(), 'file03.ad.doman.dk')).toBe(true);
		expect(coversHost(cert({ commonName: null, san: ['DNS:nas.doman.dk'] }), 'nas.doman.dk')).toBe(true);
		expect(coversHost(cert({ commonName: null, san: ['DNS:*.doman.dk'] }), 'nas.doman.dk')).toBe(true);
		expect(coversHost(cert({ commonName: null, san: ['DNS:*.doman.dk'] }), 'a.b.doman.dk')).toBe(false);
		expect(coversHost(cert({ commonName: null, san: ['DNS:*.doman.dk'] }), 'doman.dk')).toBe(false);
		expect(coversHost(cert(), 'file02.ad.doman.dk')).toBe(false);
		expect(coversHost(cert({ commonName: null, san: ['IP Address:10.2.110.23'] }), '10.2.110.23')).toBe(true);
	});
});

describe('how Remora trusts the server afterwards', () => {
	it('uses no pin for a production Let\'s Encrypt certificate (a renewal changes its fingerprint) and a pin for anything else', () => {
		expect(trustAfterSwitch(cert())).toBe('chain');
		expect(trustAfterSwitch(cert({ acmeUri: null }))).toBe('pin');
		expect(trustAfterSwitch(cert({ acmeUri: 'https://acme-staging-v02.api.letsencrypt.org/directory' }))).toBe('pin');
		expect(isStagingDirectory('https://acme-staging-v02.api.letsencrypt.org/directory')).toBe(true);
		expect(isStagingDirectory(null)).toBe(false);
	});
});

describe('useProblem', () => {
	const host = 'file03.ad.doman.dk';
	it('lets a valid certificate for the host through', () => {
		expect(useProblem(cert(), host, NOW)).toBeNull();
	});
	it('refuses what could not work, and says why', () => {
		expect(useProblem(cert({ kind: 'csr' }), host, NOW)).toMatch(/signing request/);
		expect(useProblem(cert({ kind: 'ca' }), host, NOW)).toMatch(/authority/);
		expect(useProblem(cert({ usedByUi: true }), host, NOW)).toMatch(/already uses/);
		expect(useProblem(cert({ expired: true }), host, NOW)).toMatch(/expired/);
		expect(useProblem(cert({ validUntil: NOW - 1 }), host, NOW)).toMatch(/expired/);
		expect(useProblem(cert({ validFrom: NOW + DAY }), host, NOW)).toMatch(/not valid yet/);
		expect(useProblem(cert({ acmeUri: 'https://acme-staging-v02.api.letsencrypt.org/directory' }), host, NOW)).toMatch(/test directory/);
		expect(useProblem(cert({ fingerprint: null }), host, NOW)).toMatch(/fingerprint/);
		expect(useProblem(cert(), 'file02.ad.doman.dk', NOW)).toMatch(/not made for file02/);
	});
});
