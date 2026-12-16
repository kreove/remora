import { describe, expect, it } from 'vitest';
import { toNvme } from './nvmeof.ts';
import { raw } from './testing/nvme-state.ts';
import { NVME_HOST_FIELDS, NVME_LINK_FIELDS } from '../api/fields.ts';
import { nvmeHostLinksQuery, nvmeHostsQuery } from './queries.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';

describe('toNvme', () => {
	const s = toNvme(raw());

	it('joins subsystems with their namespaces, ports, hosts and sessions', () => {
		const vm1 = s.subsystems.find((x) => x.name === 'vm1')!;
		expect(vm1).toMatchObject({ id: 1, nqn: 'nqn.2011-06.com.truenas:vm1', allowAnyHost: false, sessions: 1 });
		expect(vm1.namespaces).toEqual([{ id: 10, nsid: 1, type: 'ZVOL', path: 'zvol/tank/vm1', size: null, enabled: true, locked: false }]);
		expect(vm1.ports).toEqual([{ port: 1, link: 50 }]);
		expect(vm1.hosts).toEqual([{ host: 1, nqn: 'nqn.2014-08.org.nvmexpress:uuid:11111111-2222-3333-4444-555555555555', link: 60 }]);
		const scratch = s.subsystems.find((x) => x.name === 'scratch')!;
		expect(scratch.namespaces[0]).toMatchObject({ type: 'FILE', size: 1073741824, enabled: false });
		expect(scratch.sessions).toBe(0);
	});

	it('knows which subsystems a port and a host belong to', () => {
		expect(s.ports.find((p) => p.id === 1)).toMatchObject({ transport: 'TCP', address: '10.2.110.23', service: '4420', enabled: true, subsystems: [1] });
		expect(s.ports.find((p) => p.id === 2)).toMatchObject({ enabled: false, subsystems: [] });
		expect(s.hosts.map((h) => h.subsystems)).toEqual([[1], []]);
		expect(s.sessions[0]).toMatchObject({ subsystem: 1, subsystemName: 'vm1', port: 1, address: '10.2.110.31' });
	});

	it('reads a link whose sides come flattened or as ids', () => {
		const flat = toNvme(raw({ portLinks: [{ id: 50, 'port.id': 1, 'subsys.id': 1 }], hostLinks: [{ id: 60, host_id: 1, subsys_id: 1 }] }));
		expect(flat.subsystems[0]!.ports).toEqual([{ port: 1, link: 50 }]);
		expect(flat.subsystems[0]!.hosts).toHaveLength(1);
	});

	it('survives missing and odd data', () => {
		const empty = toNvme(raw({ service: null, global: null, subsystems: null, namespaces: undefined, ports: 'x', hosts: [{}], portLinks: [{ id: 1 }], hostLinks: [null], sessions: {} }));
		expect(empty.subsystems).toEqual([]);
		expect(empty.ports).toEqual([]);
		expect(empty.service).toBeNull();
	});

	it('says what stands out', () => {
		const text = s.notes.map((n) => n.text).join('\n');
		expect(text).toMatch(/scratch is not offered on any port/);
		expect(text).toMatch(/scratch is open/);
		expect(text).toMatch(/Namespace 1 of scratch is switched off/);
		expect(text).toMatch(/Port 2 \(10\.2\.110\.24\) offers no subsystem/);
		expect(text).not.toMatch(/vm1/);
	});

	it('reports a stopped service, a service not set to start at boot, RDMA without RDMA and a locked namespace', () => {
		const stopped = toNvme(raw({ service: [{ service: 'nvmet', state: 'STOPPED', enable: false }] }));
		expect(stopped.notes.map((n) => n.text).join('\n')).toMatch(/service is stopped: the 2 subsystems/);
		expect(stopped.notes.map((n) => n.text).join('\n')).toMatch(/also not set to start at boot/);
		const odd = toNvme(raw({ ports: [{ id: 1, addr_trtype: 'RDMA', addr_traddr: '10.0.0.1', addr_trsvcid: 4420, enabled: true }], namespaces: [{ id: 10, nsid: 1, device_type: 'ZVOL', device_path: 'zvol/a/b', enabled: true, locked: true, subsys: { id: 1 } }] }));
		const t = odd.notes.map((n) => n.text).join('\n');
		expect(t).toMatch(/uses RDMA/);
		expect(t).toMatch(/locked dataset/);
	});

	it('concludes nothing from lists it could not read', () => {
		const partial = toNvme(raw({ subsystems: null, problems: ['Subsystems: boom'] }));
		expect(partial.problems).toEqual(['Subsystems: boom']);
		expect(partial.notes.some((n) => /no namespace|not offered/.test(n.text))).toBe(false);
	});
});

describe('no secret can come out', () => {
	it('never asks for the DH-HMAC-CHAP keys', () => {
		expect([...NVME_HOST_FIELDS, ...NVME_LINK_FIELDS].join(' ')).not.toMatch(/dhchap|key/);
		expect(JSON.stringify(nvmeHostsQuery())).not.toMatch(/dhchap/);
		expect(JSON.stringify(nvmeHostLinksQuery(1))).not.toMatch(/dhchap/);
		expect(NVME_HOST_FIELDS).toEqual(['id', 'hostnqn']);
	});

	it('asks for the links of one host at a time, never by selecting host.id (TrueNAS 27 fails on it once a link exists)', () => {
		expect(nvmeHostLinksQuery(7)).toEqual([[['host.id', '=', 7]], { select: ['id', 'subsys.id'], order_by: ['id'] }]);
		expect(NVME_LINK_FIELDS.join(' ')).not.toContain('host');
	});

	it('drops any key TrueNAS might send anyway', () => {
		const leaked = toNvme(raw({ hosts: [{ id: 1, hostnqn: 'nqn.2014-08.org.x:a', dhchap_key: 'DHHC-1:00:SECRET', dhchap_ctrl_key: 'DHHC-1:00:CTRL' }] }));
		expect(JSON.stringify(leaked)).not.toMatch(/SECRET|CTRL|dhchap/);
	});
});

describe('allowlist', () => {
	it('lists the reads, and keeps the global settings and everything else out of the writes', () => {
		for (const m of ['nvmet.global.config', 'nvmet.global.sessions', 'nvmet.subsys.query', 'nvmet.namespace.query', 'nvmet.port.query', 'nvmet.host.query', 'nvmet.port_subsys.query', 'nvmet.host_subsys.query', 'nvmet.port.transport_address_choices']) {
			expect(isReadMethod(m), m).toBe(true);
			expect(isWriteMethod(m), m).toBe(false);
		}
		for (const m of ['nvmet.subsys.create', 'nvmet.subsys.update', 'nvmet.subsys.delete', 'nvmet.namespace.create', 'nvmet.namespace.update', 'nvmet.namespace.delete', 'nvmet.port.create', 'nvmet.port.update', 'nvmet.port.delete', 'nvmet.host.create', 'nvmet.host.delete', 'nvmet.host_subsys.create', 'nvmet.host_subsys.delete', 'nvmet.port_subsys.create', 'nvmet.port_subsys.delete']) {
			expect(isWriteMethod(m), m).toBe(true);
			expect(isReadMethod(m), m).toBe(false);
		}
		// not listed: the global settings, a host's keys, key generation, host edits
		for (const m of ['nvmet.global.update', 'nvmet.host.update', 'nvmet.host.generate_key', 'nvmet.host_subsys.update', 'nvmet.port_subsys.update', 'nvmet.host.get_instance']) {
			expect(isWriteMethod(m), m).toBe(false);
			expect(isReadMethod(m), m).toBe(false);
		}
	});
});
