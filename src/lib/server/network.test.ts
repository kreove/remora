import { describe, expect, it } from 'vitest';
import { toCertificates, toInterfaces, toNetwork, toSettings } from './network.ts';

const NOW = Date.UTC(2026, 11, 7);
const iface = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: id, type: 'PHYSICAL', description: '', mtu: 1500, aliases: [], ipv4_dhcp: false, ipv6_auto: false, state: { link_state: 'LINK_STATE_UP', active_media_subtype: '1000Mb/s Twisted Pair', mtu: 1500 }, ...extra });

describe('toInterfaces', () => {
	it('shows configured addresses with their prefix and hides link-local ones', () => {
		const [i] = toInterfaces([iface('eno2', { aliases: [{ type: 'INET', address: '10.2.1.93', netmask: 24 }, { type: 'INET6', address: 'fe80::fabc:12ff:fe41:5650', netmask: 64 }] })]);
		expect(i).toMatchObject({ name: 'eno2', kind: 'physical', up: true, media: '1000Mb/s Twisted Pair', addresses: ['10.2.1.93/24'] });
	});

	it('reads VLANs with their parent and tag, and no media when the link is down', () => {
		const rows = toInterfaces([iface('vlan110', { type: 'VLAN', vlan_parent_interface: 'enp12s0', vlan_tag: 110, description: 'Kubernetes' }), iface('eno1', { state: { link_state: 'LINK_STATE_DOWN', active_media_subtype: 'Unknown Twisted Pair' } })]);
		expect(rows.find((r) => r.name === 'vlan110')).toMatchObject({ kind: 'vlan', parent: 'enp12s0', vlan: 110, description: 'Kubernetes' });
		expect(rows.find((r) => r.name === 'eno1')).toMatchObject({ up: false, media: null });
	});

	it('lists what is in use first, then by name with numbers in order', () => {
		const rows = toInterfaces([iface('eno1', { state: { link_state: 'LINK_STATE_DOWN' } }), iface('vlan102', { aliases: [{ address: '10.2.102.93', netmask: 23 }] }), iface('enp12s0'), iface('vlan11', { aliases: [{ address: '10.0.0.1', netmask: 24 }] })]);
		expect(rows.map((r) => r.name)).toEqual(['vlan11', 'vlan102', 'enp12s0', 'eno1']);
	});

	it('copes with junk and carries no MAC address', () => {
		expect(toInterfaces(null)).toEqual([]);
		expect(toInterfaces([null, 3, {}])).toEqual([]);
		expect(JSON.stringify(toInterfaces([iface('x', { state: { link_state: 'LINK_STATE_UP', link_address: 'f8:bc:12:41:56:4e' } })]))).not.toMatch(/f8:bc/);
	});
});

describe('toSettings', () => {
	it('picks the host, gateways and name servers and leaves the proxy out', () => {
		const s = toSettings({ hostname: 'file03', domain: 'ad.doman.dk', ipv4gateway: '10.2.1.1', ipv6gateway: '', nameserver1: '10.2.1.181', nameserver2: '', domains: ['k8s.doman.dk'], httpproxy: 'http://user:secret@proxy:3128' });
		expect(s).toEqual({ hostname: 'file03', domain: 'ad.doman.dk', gateway4: '10.2.1.1', gateway6: null, nameservers: ['10.2.1.181'], searchDomains: ['k8s.doman.dk'] });
		expect(JSON.stringify(s)).not.toMatch(/secret/);
		expect(toSettings({})).toBeNull();
	});
});

describe('toCertificates', () => {
	const cert = (extra: Record<string, unknown> = {}) => ({ id: 1, name: 'truenas_default', cert_type: 'CERTIFICATE', cert_type_CSR: false, common: 'localhost', san: ['DNS:localhost'], from: 'Mon Dec 29 21:16:41 2025', until: 'Sat Jan 30 21:16:41 2027', expired: false, key_type: 'RSA', key_length: 2048, ...extra });

	it('reads the dates, the key and the days left', () => {
		const [c] = toCertificates([cert()], NOW);
		expect(c).toMatchObject({ id: 1, name: 'truenas_default', kind: 'certificate', commonName: 'localhost', key: 'RSA 2048', expired: false, daysLeft: 55, validUntil: Date.UTC(2027, 0, 30, 21, 16, 41) });
	});

	it('puts what ends first at the top and signing requests (no date) last', () => {
		const rows = toCertificates([cert({ id: 2, name: 'csr', cert_type_CSR: true, until: null }), cert({ id: 3, name: 'late', until: 'Sat Jan 30 21:16:41 2030' }), cert({ id: 4, name: 'soon', until: 'Sat Jan 30 21:16:41 2027' })], NOW);
		expect(rows.map((r) => r.name)).toEqual(['soon', 'late', 'csr']);
		expect(rows[2]).toMatchObject({ kind: 'csr', daysLeft: null });
	});

	it('tells the certificate the web interface presents from the rest by fingerprint, whatever its spelling', () => {
		const a = cert({ id: 1, fingerprint: '4F:31:EE:BA:4E:2B:1B:7E:CB:4D:78:EE:F0:71:88:1D:DC:7D:A0:3D' });
		const b = cert({ id: 2, name: 'other', fingerprint: '00:31:EE:BA:4E:2B:1B:7E:CB:4D:78:EE:F0:71:88:1D:DC:7D:A0:3D' });
		const rows = toCertificates([a, b], NOW, '4f31eeba4e2b1b7ecb4d78eef071881ddc7da03d');
		expect(Object.fromEntries(rows.map((r) => [r.name, r.usedByUi]))).toEqual({ truenas_default: true, other: false });
		expect(toCertificates([a], NOW, null)[0]!.usedByUi).toBe(false);
		expect(toCertificates([cert()], NOW, '4F:31:EE:BA:4E:2B:1B:7E:CB:4D:78:EE:F0:71:88:1D:DC:7D:A0:3D')[0]!.usedByUi).toBe(false);
	});

	it('reads the ACME service and the renewal days only for a certificate that came from one', () => {
		const [plain] = toCertificates([cert({ acme_uri: null, renew_days: 10 })], NOW);
		expect(plain).toMatchObject({ acmeUri: null, renewDays: null });
		const [acme] = toCertificates([cert({ acme_uri: 'https://acme-v02.api.letsencrypt.org/directory', renew_days: 10 })], NOW);
		expect(acme).toMatchObject({ acmeUri: 'https://acme-v02.api.letsencrypt.org/directory', renewDays: 10 });
	});

	it('never carries a key or a certificate body, even if one is handed in', () => {
		const out = JSON.stringify(toCertificates([cert({ privatekey: '-----BEGIN PRIVATE KEY-----', certificate: '-----BEGIN CERTIFICATE-----' })], NOW));
		expect(out).not.toMatch(/BEGIN/);
	});
});

describe('toNetwork', () => {
	it('collects the notes for an interface with no link and a certificate about to end', () => {
		const r = toNetwork({ interfaces: [iface('eno2', { state: { link_state: 'LINK_STATE_DOWN' }, aliases: [{ address: '10.2.1.93', netmask: 24 }] })], settings: null, certificates: [{ id: 1, name: 'web', cert_type: 'CERTIFICATE', until: 'Fri Dec 25 00:00:00 2026', expired: false }], problems: [] }, NOW);
		expect(r.notes.map((n) => n.tone)).toEqual(['bad', 'warn']);
		expect(r.settings).toBeNull();
	});
});
