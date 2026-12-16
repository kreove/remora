import { describe, expect, it } from 'vitest';
import { allowEntryProblem, hostWithPort, listenProblem, localeProblem, ntpAddressProblem, ntpChanged, ntpProblems, NTP_DEFAULTS, portOfHost, portProblem, protocolsProblem, webChanged, webProblems, type WebAccess } from './sys-settings.ts';

const web: WebAccess = { httpPort: 80, httpsPort: 443, httpsRedirect: true, protocols: ['TLSv1.2', 'TLSv1.3'], addresses: ['0.0.0.0'], v6addresses: ['::'], allowlist: [] };

describe('locale', () => {
	const tz = [{ id: 'Europe/Copenhagen', label: 'Europe/Copenhagen' }];
	it('takes only what the server offers', () => {
		expect(localeProblem('time zone', 'Europe/Copenhagen', tz)).toBeNull();
		expect(localeProblem('time zone', 'Mars/Base', tz)).toMatch(/not a time zone/);
		expect(localeProblem('time zone', '', tz)).toMatch(/Pick/);
		expect(localeProblem('keyboard layout', 'us', null)).toMatch(/could not be read/);
	});
});

describe('NTP', () => {
	it('checks addresses', () => {
		for (const a of ['pool.ntp.org', '10.0.0.1', 'time.example.com.', 'fd00::1', 'ntp1']) expect(ntpAddressProblem(a), a).toBeNull();
		for (const a of ['', 'a b', 'http://x', 'x@y', '300.1.1.1', '-bad.example', 'x'.repeat(254)]) expect(ntpAddressProblem(a), a).not.toBeNull();
	});
	it('checks polls', () => {
		expect(ntpProblems({ ...NTP_DEFAULTS, address: 'pool.ntp.org' })).toEqual([]);
		expect(ntpProblems({ ...NTP_DEFAULTS, address: 'x.org', minpoll: 10, maxpoll: 6 })[0]).toMatch(/lower than/);
		expect(ntpProblems({ ...NTP_DEFAULTS, address: 'x.org', minpoll: 2 })[0]).toMatch(/from 4 to 17/);
		expect(ntpProblems({ ...NTP_DEFAULTS, address: 'x.org', maxpoll: 18 })[0]).toMatch(/from 4 to 17/);
	});
	it('sees what changed (case in the address does not count)', () => {
		const a = { ...NTP_DEFAULTS, address: 'Pool.NTP.org' };
		expect(ntpChanged(a, { ...a, address: 'pool.ntp.org' })).toEqual([]);
		expect(ntpChanged(a, { ...a, prefer: true, maxpoll: 9 })).toEqual(['prefer', 'maxpoll']);
	});
});

describe('web interface access', () => {
	it('accepts the defaults', () => expect(webProblems(web, ['0.0.0.0', '10.0.0.5'], ['::'])).toBeNull());
	it('refuses ports that collide', () => {
		expect(portProblem('The HTTPS port', 8443)).toBeNull();
		expect(portProblem('The HTTPS port', 0)).toMatch(/1 to 65535/);
		expect(portProblem('The HTTPS port', 22)).toMatch(/SSH/);
		expect(webProblems({ ...web, httpPort: 443 }, null, null)).toMatch(/differ/);
	});
	it('needs a listen address of each family from the ones the server has', () => {
		expect(listenProblem(4, [], null)).toMatch(/at least one/);
		expect(listenProblem(4, ['10.0.0.5'], ['0.0.0.0'])).toMatch(/not an address this server has/);
		expect(listenProblem(4, ['::'], null)).toMatch(/not an IPv4/);
		expect(listenProblem(6, ['::', '::'], null)).toMatch(/twice/);
	});
	it('keeps a TLS version modern clients speak', () => {
		expect(protocolsProblem(['TLSv1.3'])).toBeNull();
		expect(protocolsProblem(['TLSv1', 'TLSv1.1'])).toMatch(/Keep TLS 1.2 or 1.3/);
		expect(protocolsProblem([])).toMatch(/at least one/);
		expect(protocolsProblem(['SSLv3'])).toMatch(/not a TLS version/);
	});
	it('checks the allow list', () => {
		for (const e of ['10.0.0.0/8', '192.168.1.5', 'fd00::/8']) expect(allowEntryProblem(e), e).toBeNull();
		for (const e of ['', 'nope', '10.0.0.0/33', '10.0.0.0/8/8', 'fd00::/129']) expect(allowEntryProblem(e), e).not.toBeNull();
		expect(webProblems({ ...web, allowlist: ['10.0.0.0/8', '10.0.0.0/8'] }, null, null)).toMatch(/twice/);
	});
	it('names what changed', () => {
		expect(webChanged(web, { ...web })).toEqual([]);
		expect(webChanged(web, { ...web, httpsPort: 8443, allowlist: ['10.0.0.0/8'], protocols: ['TLSv1.3'] })).toEqual(['HTTPS port', 'TLS versions', 'allow list']);
		expect(webChanged(web, { ...web, addresses: ['10.0.0.5'] })).toEqual(['listen addresses']);
		expect(webChanged(web, { ...web, httpsRedirect: false })).toEqual(['HTTPS redirect']);
	});
});

describe('host and port', () => {
	it('writes a port only when it is not 443', () => {
		expect(hostWithPort('nas.lan', 443)).toBe('nas.lan');
		expect(hostWithPort('nas.lan', 8443)).toBe('nas.lan:8443');
		expect(hostWithPort('nas.lan:9443', 8443)).toBe('nas.lan:8443');
		expect(hostWithPort('nas.lan:9443', 443)).toBe('nas.lan');
		expect(hostWithPort('10.0.0.5', 8443)).toBe('10.0.0.5:8443');
		expect(hostWithPort('[fd00::5]:9443', 8443)).toBe('[fd00::5]:8443');
		expect(hostWithPort('fd00::5', 8443)).toBe('[fd00::5]:8443');
	});
	it('reads the port back', () => {
		expect(portOfHost('nas.lan')).toBe(443);
		expect(portOfHost('nas.lan:8443')).toBe(8443);
		expect(portOfHost('[fd00::5]')).toBe(443);
		expect(portOfHost('[fd00::5]:8443')).toBe(8443);
	});
});
