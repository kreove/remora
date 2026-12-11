import type { NvmeRaw } from '../nvmeof.ts';

/** A small, consistent NVMe-oF picture as TrueNAS would answer it: two subsystems (one closed with a listed host, one open), a zvol and a file namespace, two ports, one session. */
export const raw = (o: Partial<NvmeRaw> = {}): NvmeRaw => ({
	service: [{ service: 'nvmet', state: 'RUNNING', enable: true }],
	global: { basenqn: 'nqn.2011-06.com.truenas', rdma: false, ana: false, kernel: true, xport_referral: false },
	subsystems: [
		{ id: 1, name: 'vm1', subnqn: 'nqn.2011-06.com.truenas:vm1', allow_any_host: false, serial: 'abc', hosts: [1], namespaces: [10], ports: [1] },
		{ id: 2, name: 'scratch', subnqn: 'nqn.2011-06.com.truenas:scratch', allow_any_host: true, serial: 'def', hosts: [], namespaces: [11], ports: [] }
	],
	namespaces: [
		{ id: 10, nsid: 1, device_type: 'ZVOL', device_path: 'zvol/tank/vm1', filesize: null, enabled: true, locked: false, subsys: { id: 1, name: 'vm1' } },
		{ id: 11, nsid: 1, device_type: 'FILE', device_path: '/mnt/tank/nvme/scratch.img', filesize: 1073741824, enabled: false, locked: false, subsys: { id: 2, name: 'scratch' } }
	],
	ports: [
		{ id: 1, addr_trtype: 'TCP', addr_traddr: '10.2.110.23', addr_trsvcid: 4420, addr_adrfam: 'IPV4', enabled: true, index: 1 },
		{ id: 2, addr_trtype: 'TCP', addr_traddr: '10.2.110.24', addr_trsvcid: 4420, addr_adrfam: 'IPV4', enabled: false, index: 2 }
	],
	hosts: [
		{ id: 1, hostnqn: 'nqn.2014-08.org.nvmexpress:uuid:11111111-2222-3333-4444-555555555555' },
		{ id: 2, hostnqn: 'nqn.2014-08.org.nvmexpress:uuid:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }
	],
	portLinks: [{ id: 50, port: { id: 1 }, subsys: { id: 1 } }],
	hostLinks: [{ id: 60, host: { id: 1 }, subsys: { id: 1 } }],
	sessions: [{ ctrl: 1, host_traddr: '10.2.110.31', hostnqn: 'nqn.2014-08.org.nvmexpress:uuid:11111111-2222-3333-4444-555555555555', port_id: 1, subsys_id: 1 }],
	problems: [],
	now: 1_000,
	...o
});
