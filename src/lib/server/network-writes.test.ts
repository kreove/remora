import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { netSimpleBlocked, parseNetSimpleInput, runNetSimple, type NetState } from './network-writes.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import type { NetInterface } from '../network.ts';

const eno1: NetInterface = {
	name: 'eno1', kind: 'physical', description: '', up: true, media: null, mtu: 1500, addresses: ['10.2.110.23/24'], dhcp: false, parent: null, vlan: null, members: [],
	aliases: [{ type: 'INET', address: '10.2.110.23', netmask: 24 }], ipv4Dhcp: false, ipv6Auto: false, configuredMtu: null, vlanPcp: null, bridge: null, lag: null
};
const state = (over: Partial<NetState> = {}): NetState => ({
	interfaces: [eno1],
	settings: { hostname: 'file03', domain: 'ad.doman.dk', gateway4: '10.2.110.1', gateway6: null, nameservers: ['10.2.110.10'], searchDomains: [] },
	routes: [{ id: 1, destination: '10.5.0.0/16', gateway: '10.2.110.254', description: 'lab' }],
	problems: [],
	...over
});
const same = { hostname: 'file03', domain: 'ad.doman.dk', gateway4: '10.2.110.1', gateway6: '', nameservers: ['10.2.110.10'], searchDomains: [] as string[] };

describe('input', () => {
	it('takes only the keys of the action', () => {
		expect(parseNetSimpleInput({ action: 'net-settings', settings: same, confirm: 'file03' })).toEqual({ action: 'net-settings', settings: same, confirm: 'file03' });
		expect(() => parseNetSimpleInput({ action: 'net-settings', settings: { ...same, httpproxy: 'http://x' }, confirm: '' })).toThrow(/Not accepted here: httpproxy/);
		expect(() => parseNetSimpleInput({ action: 'net-settings', settings: same, confirm: '', extra: 1 })).toThrow(/Not accepted here: extra/);
		expect(() => parseNetSimpleInput({ action: 'route-create', route: { destination: 'a', gateway: 'b', description: '', metric: 5 } })).toThrow(/Not accepted here: metric/);
		expect(() => parseNetSimpleInput({ action: 'route-delete', id: 'x' })).toThrow(/Pick a route/);
		expect(() => parseNetSimpleInput({ action: 'net-reboot' })).toThrow(/Unknown network action/);
	});
});

describe('what stops a settings change', () => {
	const input = (settings: Partial<typeof same>, confirm = '') => parseNetSimpleInput({ action: 'net-settings', settings: { ...same, ...settings }, confirm });
	it('needs something to change and a state it could read', () => {
		expect(netSimpleBlocked(input({}), state())).toMatch(/Nothing to change/);
		expect(netSimpleBlocked(input({ domain: 'x.dk' }), state({ settings: null }))).toMatch(/could not be read/);
		expect(netSimpleBlocked(input({ domain: 'x.dk' }), state({ problems: ['Interfaces: boom'] }))).toMatch(/interfaces could not be read/);
	});
	it('changes name servers and the domain without a typed name', () => {
		expect(netSimpleBlocked(input({ nameservers: ['1.1.1.1'] }), state())).toBeNull();
		expect(netSimpleBlocked(input({ domain: 'x.dk' }), state())).toBeNull();
	});
	it('wants the current host name typed for a new host name or gateway', () => {
		expect(netSimpleBlocked(input({ hostname: 'file04' }), state())).toMatch(/Type the server's current host name, file03/);
		expect(netSimpleBlocked(input({ hostname: 'file04' }, 'file04'), state())).toMatch(/Type the server's current host name/);
		expect(netSimpleBlocked(input({ hostname: 'file04' }, 'file03'), state())).toBeNull();
		expect(netSimpleBlocked(input({ gateway4: '10.2.110.2' }), state())).toMatch(/Type/);
		expect(netSimpleBlocked(input({ gateway4: '10.2.110.2' }, 'file03'), state())).toBeNull();
	});
	it('refuses a gateway no interface can reach, and bad values', () => {
		expect(netSimpleBlocked(input({ gateway4: '10.9.9.1' }, 'file03'), state())).toMatch(/could not be reached/);
		expect(netSimpleBlocked(input({ nameservers: ['nope'] }), state())).toMatch(/not an IP address/);
	});
});

describe('what stops a route change', () => {
	const create = (route: Partial<{ destination: string; gateway: string; description: string }> = {}) => parseNetSimpleInput({ action: 'route-create', route: { destination: '10.6.0.0/16', gateway: '10.2.110.254', description: '', ...route } });
	it('creates a new route, not a repeat or the default route', () => {
		expect(netSimpleBlocked(create(), state())).toBeNull();
		expect(netSimpleBlocked(create({ destination: '10.5.0.0/16' }), state())).toMatch(/already a route/);
		expect(netSimpleBlocked(create({ destination: '0.0.0.0/0' }), state())).toMatch(/default gateway/);
		expect(netSimpleBlocked(create(), state({ routes: null }))).toMatch(/could not be read/);
	});
	it('changes and deletes a route that is there', () => {
		const up = (route: object) => parseNetSimpleInput({ action: 'route-update', id: 1, route: { destination: '10.5.0.0/16', gateway: '10.2.110.254', description: 'lab', ...route } });
		expect(netSimpleBlocked(up({}), state())).toMatch(/Nothing to change/);
		expect(netSimpleBlocked(up({ description: 'new' }), state())).toBeNull();
		expect(netSimpleBlocked(parseNetSimpleInput({ action: 'route-update', id: 9, route: { destination: '10.5.0.0/16', gateway: '10.2.110.254', description: '' } }), state())).toMatch(/no longer there/);
		expect(netSimpleBlocked(parseNetSimpleInput({ action: 'route-delete', id: 1 }), state())).toBeNull();
		expect(netSimpleBlocked(parseNetSimpleInput({ action: 'route-delete', id: 2 }), state())).toMatch(/no longer there/);
	});
});

describe('against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		for (const m of ['network.configuration.update', 'staticroute.update', 'staticroute.delete']) server.handlers.set(m, () => null);
		server.handlers.set('staticroute.create', () => ({ id: 2 }));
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

	it('sends only the settings that differ, and the audit target names them', async () => {
		const input = parseNetSimpleInput({ action: 'net-settings', settings: { ...same, nameservers: ['1.1.1.1', '9.9.9.9'], hostname: 'file04' }, confirm: 'file03' });
		await runNetSimple(writer, actor, input, state(), 'file03');
		expect(server.calls.filter((c) => c.method === 'network.configuration.update')).toEqual([{ method: 'network.configuration.update', params: [{ hostname: 'file04', nameserver1: '1.1.1.1', nameserver2: '9.9.9.9', nameserver3: '' }] }]);
		const target = JSON.parse(audit[0]!.slice(8)).target as string;
		expect(target).toBe('network settings of file03: host name file04; name servers 1.1.1.1, 9.9.9.9');
	});

	it('creates, changes and deletes a route with the exact fields', async () => {
		await runNetSimple(writer, actor, parseNetSimpleInput({ action: 'route-create', route: { destination: '10.6.0.0/16', gateway: '10.2.110.254', description: 'x' } }), state(), 'file03');
		await runNetSimple(writer, actor, parseNetSimpleInput({ action: 'route-update', id: 1, route: { destination: '10.5.0.0/16', gateway: '10.2.110.253', description: 'lab' } }), state(), 'file03');
		await runNetSimple(writer, actor, parseNetSimpleInput({ action: 'route-delete', id: 1 }), state(), 'file03');
		expect(server.calls.filter((c) => c.method.startsWith('staticroute.'))).toEqual([
			{ method: 'staticroute.create', params: [{ destination: '10.6.0.0/16', gateway: '10.2.110.254', description: 'x' }] },
			{ method: 'staticroute.update', params: [1, { gateway: '10.2.110.253' }] },
			{ method: 'staticroute.delete', params: [1] }
		]);
	});
});

describe('allowlist', () => {
	it('lists the network writes on the write connection only, and none of the pieces Remora never sends', () => {
		for (const m of ['network.configuration.update', 'staticroute.create', 'staticroute.update', 'staticroute.delete', 'interface.create', 'interface.update', 'interface.delete', 'interface.commit', 'interface.checkin', 'interface.rollback']) {
			expect(isWriteMethod(m), m).toBe(true);
			expect(isReadMethod(m), m).toBe(false);
		}
		for (const m of ['staticroute.query', 'interface.network_config_to_be_removed', 'interface.ip_in_use']) expect(isReadMethod(m), m).toBe(true);
		for (const m of ['interface.has_pending_changes', 'interface.checkin_waiting']) {
			expect(isReadMethod(m), m).toBe(false);
			expect(isWriteMethod(m), m).toBe(true);
		}
		for (const m of ['interface.cancel_rollback', 'network.configuration.config_update', 'interface.save_default_route', 'staticroute.bulk']) expect(isWriteMethod(m), m).toBe(false);
	});
});
